#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
HandSOS Microservice — CareVault Women & Child Safety Platform
Flask production server wrapping the HandSOS MediaPipe + TensorFlow gesture
detection model.  Exposes REST endpoints for stream management, alert
retrieval, status reporting and an MJPEG video feed with live overlay.
"""

import copy
import csv
import itertools
import logging
import os
import queue
import sys
import threading
import time
import uuid
from collections import Counter, deque
from datetime import datetime, timezone

import cv2 as cv
import numpy as np
import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, request, send_from_directory
from flask_cors import CORS

# ---------------------------------------------------------------------------
# Environment
# ---------------------------------------------------------------------------
load_dotenv()

HOST = os.getenv("HOST", "0.0.0.0")
PORT = int(os.getenv("PORT", 5002))
FRAME_SKIP = int(os.getenv("FRAME_SKIP", 3))
HELP_THRESHOLD = int(os.getenv("HELP_THRESHOLD", 5))
EVIDENCE_DIR = os.path.abspath(os.getenv("EVIDENCE_DIR", "./evidence"))
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
ALERT_BACKEND_URL = os.getenv(
    "ALERT_BACKEND_URL", "http://localhost:3001/api/internal/sos-alert"
)
MIN_DETECTION_CONFIDENCE = float(os.getenv("MIN_DETECTION_CONFIDENCE", 0.5))
MIN_TRACKING_CONFIDENCE = float(os.getenv("MIN_TRACKING_CONFIDENCE", 0.5))
INTERNAL_API_KEY = os.getenv("INTERNAL_API_KEY", "internal_secret_key_change_this_in_production")

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("handsos")

# ---------------------------------------------------------------------------
# Path bootstrap — import model + utils from models/handsos WITHOUT
# modifying any files inside that directory.
# ---------------------------------------------------------------------------
SERVICE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_BASE = os.path.join(SERVICE_DIR, "..", "..", "models", "handsos")
MODEL_BASE = os.path.normpath(MODEL_BASE)

# Prepend so our copies shadow nothing and model's own relative imports work.
sys.path.insert(0, MODEL_BASE)

from model.keypoint_classifier.keypoint_classifier import KeyPointClassifier          # noqa: E402
from model.point_history_classifier.point_history_classifier import PointHistoryClassifier  # noqa: E402
from utils.cvfpscalc import CvFpsCalc                                                 # noqa: E402

# ---------------------------------------------------------------------------
# Model file paths (absolute, resolved from MODEL_BASE)
# ---------------------------------------------------------------------------
KEYPOINT_MODEL_PATH = os.path.join(
    MODEL_BASE, "model", "keypoint_classifier", "keypoint_classifier.tflite"
)
KEYPOINT_LABEL_PATH = os.path.join(
    MODEL_BASE, "model", "keypoint_classifier", "keypoint_classifier_label.csv"
)
POINT_HISTORY_MODEL_PATH = os.path.join(
    MODEL_BASE, "model", "point_history_classifier", "point_history_classifier.tflite"
)
POINT_HISTORY_LABEL_PATH = os.path.join(
    MODEL_BASE,
    "model",
    "point_history_classifier",
    "point_history_classifier_label.csv",
)

# ---------------------------------------------------------------------------
# Redis (optional) — fail gracefully if unavailable
# ---------------------------------------------------------------------------
_redis_client = None
try:
    import redis

    _redis_client = redis.from_url(REDIS_URL, socket_connect_timeout=2)
    _redis_client.ping()
    logger.info("Redis connected at %s", REDIS_URL)
except Exception as exc:
    logger.warning("Redis unavailable (%s) — alerts will NOT be published.", exc)
    _redis_client = None

# ---------------------------------------------------------------------------
# Evidence directory
# ---------------------------------------------------------------------------
os.makedirs(EVIDENCE_DIR, exist_ok=True)

# ---------------------------------------------------------------------------
# Global state (protected by _state_lock)
# ---------------------------------------------------------------------------
_state_lock = threading.Lock()
_alerts: list[dict] = []          # Capped at 100 most-recent alerts
MAX_ALERTS = 100

# Stream runtime state
_stream_running = False
_stream_camera_id = ""
_stream_fps = 0.0
_stream_frame_count = 0

# Shared frame for MJPEG feed (last annotated frame as JPEG bytes)
_latest_frame_lock = threading.Lock()
_latest_frame_bytes: bytes | None = None

# Queues for producer → consumer pipeline
_capture_queue: queue.Queue = queue.Queue(maxsize=10)   # raw BGR frames
_annotated_queue: queue.Queue = queue.Queue(maxsize=10)  # annotated BGR frames

# Stop event
_stop_event = threading.Event()

# ---------------------------------------------------------------------------
# Helper: geometry & pre-processing (inlined from original app.py)
# ---------------------------------------------------------------------------


def _calc_bounding_rect(image: np.ndarray, landmarks) -> list[int]:
    h, w = image.shape[:2]
    pts = np.array(
        [
            [
                min(int(lm.x * w), w - 1),
                min(int(lm.y * h), h - 1),
            ]
            for lm in landmarks.landmark
        ],
        dtype=int,
    )
    x, y, bw, bh = cv.boundingRect(pts)
    return [x, y, x + bw, y + bh]


def _calc_landmark_list(image: np.ndarray, landmarks) -> list[list[int]]:
    h, w = image.shape[:2]
    return [
        [min(int(lm.x * w), w - 1), min(int(lm.y * h), h - 1)]
        for lm in landmarks.landmark
    ]


def _pre_process_landmark(landmark_list: list[list[int]]) -> list[float]:
    tmp = copy.deepcopy(landmark_list)
    base_x, base_y = tmp[0]
    for pt in tmp:
        pt[0] -= base_x
        pt[1] -= base_y
    flat = list(itertools.chain.from_iterable(tmp))
    max_val = max(map(abs, flat)) or 1.0
    return [v / max_val for v in flat]


def _pre_process_point_history(
    image: np.ndarray, point_history: deque
) -> list[float]:
    h, w = image.shape[:2]
    tmp = copy.deepcopy(list(point_history))
    base_x, base_y = tmp[0] if tmp else (0, 0)
    normalised = []
    for pt in tmp:
        normalised.extend(
            [(pt[0] - base_x) / (w or 1), (pt[1] - base_y) / (h or 1)]
        )
    return normalised


# ---------------------------------------------------------------------------
# Helper: drawing (inlined from original app.py)
# ---------------------------------------------------------------------------


def _draw_landmarks(image: np.ndarray, pts: list[list[int]]) -> np.ndarray:
    connections = [
        (2, 3), (3, 4),                        # thumb
        (5, 6), (6, 7), (7, 8),                # index
        (9, 10), (10, 11), (11, 12),           # middle
        (13, 14), (14, 15), (15, 16),          # ring
        (17, 18), (18, 19), (19, 20),          # little
        (0, 1), (1, 2), (2, 5), (5, 9),       # palm
        (9, 13), (13, 17), (17, 0),
    ]
    for a, b in connections:
        cv.line(image, tuple(pts[a]), tuple(pts[b]), (0, 0, 0), 6)
        cv.line(image, tuple(pts[a]), tuple(pts[b]), (255, 255, 255), 2)
    return image


def _draw_bounding_rect(
    image: np.ndarray, brect: list[int], label: str, is_help: bool
) -> np.ndarray:
    colour = (0, 0, 255) if is_help else (0, 0, 0)
    cv.rectangle(image, (brect[0], brect[1]), (brect[2], brect[3]), colour, 2)
    cv.rectangle(
        image, (brect[0], brect[1] - 22), (brect[2], brect[1]), colour, -1
    )
    cv.putText(
        image,
        label,
        (brect[0] + 5, brect[1] - 4),
        cv.FONT_HERSHEY_SIMPLEX,
        0.6,
        (255, 255, 255),
        1,
        cv.LINE_AA,
    )
    return image


def _draw_hud(image: np.ndarray, fps: float, alert_count: int) -> np.ndarray:
    # FPS
    cv.putText(
        image, f"FPS:{fps:.1f}", (10, 30),
        cv.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 0), 4, cv.LINE_AA,
    )
    cv.putText(
        image, f"FPS:{fps:.1f}", (10, 30),
        cv.FONT_HERSHEY_SIMPLEX, 1.0, (255, 255, 255), 2, cv.LINE_AA,
    )
    # Alert counter
    cv.putText(
        image, f"Alerts:{alert_count}", (10, 60),
        cv.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 255), 2, cv.LINE_AA,
    )
    # Timestamp
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    cv.putText(
        image, ts, (10, image.shape[0] - 10),
        cv.FONT_HERSHEY_SIMPLEX, 0.5, (200, 200, 200), 1, cv.LINE_AA,
    )
    return image


# ---------------------------------------------------------------------------
# Alert management
# ---------------------------------------------------------------------------


def _store_alert(alert: dict) -> None:
    with _state_lock:
        _alerts.append(alert)
        if len(_alerts) > MAX_ALERTS:
            _alerts.pop(0)


def _publish_alert(alert: dict) -> None:
    """Publish to Redis and POST to backend; both are best-effort."""
    import json

    payload = json.dumps(alert, default=str)

    # Redis publish
    if _redis_client is not None:
        try:
            _redis_client.publish("handsos:alerts", payload)
            logger.info("Alert %s published to Redis.", alert["alert_id"])
        except Exception as exc:
            logger.warning("Redis publish failed: %s", exc)

    # Backend POST
    try:
        headers = {
            "Content-Type": "application/json",
            "X-Internal-Key": INTERNAL_API_KEY
        }
        resp = requests.post(
            ALERT_BACKEND_URL,
            json=alert,
            headers=headers,
            timeout=5,
        )
        if resp.ok:
            logger.info(
                "Alert %s forwarded to backend (HTTP %s).",
                alert["alert_id"],
                resp.status_code,
            )
        else:
            logger.warning(
                "Backend returned HTTP %s for alert %s.",
                resp.status_code,
                alert["alert_id"],
            )
    except Exception as exc:
        logger.warning("Backend POST failed: %s", exc)


def _create_alert(
    camera_id: str, confidence: float, frame: np.ndarray
) -> dict:
    alert_id = str(uuid.uuid4())
    ts = datetime.now(timezone.utc).isoformat()
    evidence_path = os.path.join(EVIDENCE_DIR, f"{alert_id}.jpg")

    # Save evidence frame
    cv.imwrite(evidence_path, frame)
    logger.info("Evidence saved: %s", evidence_path)

    alert = {
        "alert_id": alert_id,
        "timestamp": ts,
        "camera_id": camera_id,
        "gesture": "HELP",
        "confidence": round(float(confidence), 4),
        "evidence_image_path": os.path.abspath(evidence_path),
    }
    _store_alert(alert)
    threading.Thread(target=_publish_alert, args=(alert,), daemon=True).start()
    return alert


# ---------------------------------------------------------------------------
# Video-capture thread
# ---------------------------------------------------------------------------


def _capture_worker(source, stop_event: threading.Event) -> None:
    """
    Reads frames from *source* (int device index or str RTSP/file URL)
    and pushes them onto _capture_queue, honouring FRAME_SKIP.
    """
    global _stream_frame_count, _stream_fps

    cap = cv.VideoCapture(source)
    if not cap.isOpened():
        logger.error("Cannot open video source: %s", source)
        stop_event.set()
        return

    logger.info("Capture started: %s", source)
    fps_calc = CvFpsCalc(buffer_len=10)
    frame_idx = 0

    while not stop_event.is_set():
        ret, frame = cap.read()
        if not ret:
            logger.warning("Stream ended or frame read failed. Stopping capture.")
            stop_event.set()
            break

        frame_idx += 1
        fps = fps_calc.get()
        with _state_lock:
            _stream_frame_count = frame_idx
            _stream_fps = fps

        # Frame skipping — only push every FRAME_SKIP-th frame
        if frame_idx % FRAME_SKIP != 0:
            continue

        frame = cv.flip(frame, 1)   # Mirror (consistent with original)

        try:
            _capture_queue.put_nowait(frame)
        except queue.Full:
            # Drop oldest frame to keep pipeline fresh
            try:
                _capture_queue.get_nowait()
            except queue.Empty:
                pass
            _capture_queue.put_nowait(frame)

    cap.release()
    logger.info("Capture worker stopped.")


# ---------------------------------------------------------------------------
# Inference thread
# ---------------------------------------------------------------------------


def _inference_worker(camera_id: str, stop_event: threading.Event) -> None:
    """
    Reads raw frames from _capture_queue, runs MediaPipe + TFLite inference,
    annotates frames, and pushes annotated JPEG bytes to _latest_frame_bytes.
    Fires an alert when HELP is detected for HELP_THRESHOLD consecutive frames.
    """
    import mediapipe as mp

    # ---- Load models with absolute paths ----
    keypoint_clf = KeyPointClassifier(model_path=KEYPOINT_MODEL_PATH)
    ph_clf = PointHistoryClassifier(model_path=POINT_HISTORY_MODEL_PATH)

    # ---- Load labels ----
    with open(KEYPOINT_LABEL_PATH, encoding="utf-8-sig") as f:
        kp_labels = [row[0] for row in csv.reader(f)]
    with open(POINT_HISTORY_LABEL_PATH, encoding="utf-8-sig") as f:
        ph_labels = [row[0] for row in csv.reader(f)]

    # ---- MediaPipe Hands ----
    mp_hands = mp.solutions.hands
    hands = mp_hands.Hands(
        static_image_mode=False,
        max_num_hands=2,
        min_detection_confidence=MIN_DETECTION_CONFIDENCE,
        min_tracking_confidence=MIN_TRACKING_CONFIDENCE,
    )

    history_length = 16
    point_history: deque = deque(maxlen=history_length)
    finger_gesture_history: deque = deque(maxlen=history_length)

    help_start_time = None
    cooldown_until = 0.0

    logger.info("Inference worker started for camera_id=%s", camera_id)

    while not stop_event.is_set():
        try:
            frame = _capture_queue.get(timeout=1.0)
        except queue.Empty:
            continue

        debug = copy.deepcopy(frame)

        # ---- MediaPipe processing ----
        rgb = cv.cvtColor(frame, cv.COLOR_BGR2RGB)
        rgb.flags.writeable = False
        results = hands.process(rgb)
        rgb.flags.writeable = True

        detected_help = False

        if results.multi_hand_landmarks:
            for hand_lms, handedness in zip(
                results.multi_hand_landmarks, results.multi_handedness
            ):
                brect = _calc_bounding_rect(debug, hand_lms)
                lm_list = _calc_landmark_list(debug, hand_lms)
                pre_lm = _pre_process_landmark(lm_list)
                pre_ph = _pre_process_point_history(debug, point_history)

                hand_sign_id = keypoint_clf(pre_lm)
                gesture_name = kp_labels[hand_sign_id]

                is_help = gesture_name.strip().lower() == "help"
                if is_help:
                    detected_help = True

                # Point-history tracking (index-finger tip)
                if gesture_name.strip().lower() == "pointer":
                    point_history.append(lm_list[8] if len(lm_list) > 8 else [0, 0])
                else:
                    point_history.append([0, 0])

                finger_gesture_id = 0
                if len(pre_ph) == history_length * 2:
                    finger_gesture_id = ph_clf(pre_ph)

                finger_gesture_history.append(finger_gesture_id)
                most_common = Counter(finger_gesture_history).most_common()
                fg_label = ph_labels[most_common[0][0]] if most_common else ""

                label_text = (
                    f"{handedness.classification[0].label}: {gesture_name}"
                    + (f" | {fg_label}" if fg_label else "")
                )
                debug = _draw_bounding_rect(debug, brect, label_text, is_help)
                debug = _draw_landmarks(debug, lm_list)
        else:
            point_history.append([0, 0])

        current_time = time.time()
        in_cooldown = current_time < cooldown_until

        if detected_help and not in_cooldown:
            if help_start_time is None:
                help_start_time = current_time
                logger.info("HELP gesture detected. Hold for 5 seconds to alert...")
            
            elapsed = current_time - help_start_time
            progress_sec = min(5.0, elapsed)
            cv.putText(
                debug,
                f"SOS HOLD: {progress_sec:.1f}s / 5.0s",
                (10, 90),
                cv.FONT_HERSHEY_SIMPLEX,
                0.7,
                (0, 0, 255) if progress_sec < 5.0 else (0, 255, 0),
                2,
                cv.LINE_AA,
            )
            
            if elapsed >= 5.0:
                logger.warning(
                    "HELP gesture confirmed (held for %.1fs) on %s. Triggering alert!",
                    elapsed,
                    camera_id,
                )
                _create_alert(
                    camera_id=camera_id,
                    confidence=0.98,
                    frame=debug,
                )
                cooldown_until = current_time + 15.0
                help_start_time = None
        else:
            help_start_time = None

        if in_cooldown:
            remaining_cooldown = cooldown_until - current_time
            cv.putText(
                debug,
                f"COOLDOWN: {remaining_cooldown:.1f}s",
                (10, 90),
                cv.FONT_HERSHEY_SIMPLEX,
                0.7,
                (255, 165, 0),
                2,
                cv.LINE_AA,
            )

        # ---- HUD overlay ----
        with _state_lock:
            ac = len(_alerts)
            fps = _stream_fps
        debug = _draw_hud(debug, fps, ac)

        # ---- Push annotated JPEG ----
        ret, buf = cv.imencode(".jpg", debug, [cv.IMWRITE_JPEG_QUALITY, 80])
        if ret:
            with _latest_frame_lock:
                global _latest_frame_bytes
                _latest_frame_bytes = buf.tobytes()

    hands.close()
    logger.info("Inference worker stopped.")


# ---------------------------------------------------------------------------
# Flask application
# ---------------------------------------------------------------------------

app = Flask(__name__)
CORS(app, resources={r"/*": {"origins": "*"}})


# ---------- MJPEG generator ----------

def _mjpeg_generator():
    while True:
        with _latest_frame_lock:
            frame = _latest_frame_bytes

        if frame is None:
            # Send a grey placeholder while waiting for first frame
            placeholder = np.full((480, 640, 3), 50, dtype=np.uint8)
            cv.putText(
                placeholder,
                "Waiting for stream...",
                (120, 240),
                cv.FONT_HERSHEY_SIMPLEX,
                1.0,
                (200, 200, 200),
                2,
                cv.LINE_AA,
            )
            _, buf = cv.imencode(".jpg", placeholder)
            frame = buf.tobytes()

        yield (
            b"--frame\r\n"
            b"Content-Type: image/jpeg\r\n\r\n" + frame + b"\r\n"
        )
        time.sleep(0.033)  # ~30 fps ceiling for the feed


# ---------- Endpoints ----------

@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"}), 200


@app.route("/api/status", methods=["GET"])
def api_status():
    with _state_lock:
        return jsonify(
            {
                "running": _stream_running,
                "camera_id": _stream_camera_id,
                "fps": round(_stream_fps, 2),
                "frame_count": _stream_frame_count,
                "alert_count": len(_alerts),
            }
        ), 200


@app.route("/api/stream/start", methods=["POST"])
def api_stream_start():
    global _stream_running, _stream_camera_id, _stream_frame_count, _stream_fps
    global _latest_frame_bytes

    data = request.get_json(force=True, silent=True) or {}

    with _state_lock:
        if _stream_running:
            return jsonify({"error": "Stream already running. Stop it first."}), 409

    # Determine source
    if "stream_url" in data:
        source = data["stream_url"]
    elif "device" in data:
        try:
            source = int(data["device"])
        except (ValueError, TypeError):
            return jsonify({"error": "'device' must be an integer."}), 400
    else:
        source = 0  # default webcam

    camera_id = str(data.get("camera_id", f"cam_{source}"))

    # Reset state
    _stop_event.clear()
    with _latest_frame_lock:
        _latest_frame_bytes = None

    with _state_lock:
        _stream_running = True
        _stream_camera_id = camera_id
        _stream_frame_count = 0
        _stream_fps = 0.0

    # Clear queues
    while not _capture_queue.empty():
        try:
            _capture_queue.get_nowait()
        except queue.Empty:
            break

    # Launch threads
    threading.Thread(
        target=_capture_worker,
        args=(source, _stop_event),
        daemon=True,
        name="capture-worker",
    ).start()

    threading.Thread(
        target=_inference_worker,
        args=(camera_id, _stop_event),
        daemon=True,
        name="inference-worker",
    ).start()

    # Monitor: if stop_event fires (e.g. stream ends), update running flag
    def _monitor():
        _stop_event.wait()
        with _state_lock:
            global _stream_running
            _stream_running = False
        logger.info("Stream stopped (monitor).")

    threading.Thread(target=_monitor, daemon=True, name="stream-monitor").start()

    logger.info("Stream started — source=%s camera_id=%s", source, camera_id)
    return jsonify(
        {"status": "started", "camera_id": camera_id, "source": str(source)}
    ), 200


@app.route("/api/stream/stop", methods=["POST"])
def api_stream_stop():
    global _stream_running

    with _state_lock:
        if not _stream_running:
            return jsonify({"error": "No stream is running."}), 409

    _stop_event.set()
    with _state_lock:
        _stream_running = False

    logger.info("Stream stop requested.")
    return jsonify({"status": "stopped"}), 200


@app.route("/api/stream/feed", methods=["GET"])
def api_stream_feed():
    return Response(
        _mjpeg_generator(),
        mimetype="multipart/x-mixed-replace; boundary=frame",
    )


@app.route("/api/alerts", methods=["GET"])
def api_alerts():
    with _state_lock:
        return jsonify(list(_alerts)), 200


@app.route("/api/alerts/<alert_id>", methods=["GET"])
def api_alert_by_id(alert_id: str):
    with _state_lock:
        for alert in _alerts:
            if alert["alert_id"] == alert_id:
                return jsonify(alert), 200
    return jsonify({"error": f"Alert '{alert_id}' not found."}), 404


@app.route("/evidence/<path:filename>", methods=["GET"])
def serve_evidence(filename: str):
    return send_from_directory(EVIDENCE_DIR, filename)


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    logger.info(
        "HandSOS microservice starting on %s:%s (MODEL_BASE=%s)",
        HOST,
        PORT,
        MODEL_BASE,
    )
    app.run(host=HOST, port=PORT, threaded=True, debug=False)
