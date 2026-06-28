"""
CareVault - Severity Microservice
===================================
Flask REST API that wraps the pre-trained incident severity model.
Exposes endpoints for single and batch severity predictions.

Endpoints:
  GET  /health            → service health check
  POST /api/predict       → single prediction
  POST /api/batch-predict → batch predictions
"""

import os
import pickle
import logging

from flask import Flask, request, jsonify
from flask_cors import CORS
from dotenv import load_dotenv

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
)
logger = logging.getLogger("severity-service")

# Model directory is always relative to this file, two levels up inside models/severity/
MODEL_DIR = os.path.join(os.path.dirname(__file__), '..', '..', 'models', 'severity')
MODEL_PATH = os.path.join(MODEL_DIR, 'incident_severity_model.pkl')
VECTORIZER_PATH = os.path.join(MODEL_DIR, 'tfidf_vectorizer.pkl')

# ---------------------------------------------------------------------------
# App initialisation
# ---------------------------------------------------------------------------
app = Flask(__name__)
CORS(app)

# ---------------------------------------------------------------------------
# Model loading
# ---------------------------------------------------------------------------
model = None
vectorizer = None
model_loaded = False
model_load_error = None


def load_artifacts() -> None:
    """Load the model and TF-IDF vectorizer from disk at startup."""
    global model, vectorizer, model_loaded, model_load_error

    try:
        logger.info("Loading TF-IDF vectorizer from: %s", VECTORIZER_PATH)
        with open(VECTORIZER_PATH, "rb") as f:
            vectorizer = pickle.load(f)

        logger.info("Loading severity model from: %s", MODEL_PATH)
        with open(MODEL_PATH, "rb") as f:
            model = pickle.load(f)

        model_loaded = True
        logger.info("Model and vectorizer loaded successfully.")
    except FileNotFoundError as exc:
        model_load_error = f"Artifact not found: {exc.filename}"
        logger.error(model_load_error)
    except Exception as exc:  # pylint: disable=broad-except
        model_load_error = f"Failed to load model artifacts: {exc}"
        logger.error(model_load_error)


# Load at import time so gunicorn workers also pick it up
load_artifacts()


# ---------------------------------------------------------------------------
# Helper utilities
# ---------------------------------------------------------------------------
VALID_SEVERITIES = {"High", "Medium", "Low"}


def normalize_label(raw: str) -> str:
    """Strip whitespace and apply title-case to a raw label from the model."""
    return str(raw).strip().title()


def get_confidence(features) -> float:
    """
    Return the confidence (probability) of the top predicted class.
    Falls back to 1.0 if the model does not expose predict_proba.
    """
    if hasattr(model, "predict_proba"):
        proba = model.predict_proba(features)
        return float(proba.max())
    return 1.0


def predict_one(description: str) -> dict:
    """
    Run the full prediction pipeline for a single description string.
    Returns a dict with severity, confidence, and description_length.
    """
    features = vectorizer.transform([description])
    raw_label = model.predict(features)[0]
    severity = normalize_label(raw_label)
    confidence = get_confidence(features)
    return {
        "severity": severity,
        "confidence": round(confidence, 4),
        "description_length": len(description),
    }


def require_model(fn):
    """Decorator that returns 503 when the model failed to load."""
    from functools import wraps

    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not model_loaded:
            return jsonify({
                "error": "Model is not available",
                "detail": model_load_error or "Unknown loading error",
            }), 503
        return fn(*args, **kwargs)
    return wrapper


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.route("/health", methods=["GET"])
def health():
    """Service liveness & model readiness check."""
    return jsonify({
        "status": "ok",
        "model_loaded": model_loaded,
        "model_error": model_load_error,
    }), 200


@app.route("/api/predict", methods=["POST"])
@require_model
def predict():
    """
    Single incident severity prediction.

    Request body (JSON):
        { "description": "<incident text>" }

    Response (JSON):
        {
            "severity": "High" | "Medium" | "Low",
            "confidence": <float 0-1>,
            "description_length": <int>
        }
    """
    data = request.get_json(silent=True) or {}
    description = data.get("description", "").strip()

    if not description:
        return jsonify({"error": "Field 'description' is required and must not be empty."}), 400

    try:
        result = predict_one(description)
        logger.info(
            "Prediction: severity=%s confidence=%.4f len=%d",
            result["severity"], result["confidence"], result["description_length"],
        )
        return jsonify(result), 200
    except Exception as exc:  # pylint: disable=broad-except
        logger.exception("Prediction error")
        return jsonify({"error": "Prediction failed", "detail": str(exc)}), 500


@app.route("/api/batch-predict", methods=["POST"])
@require_model
def batch_predict():
    """
    Batch severity predictions for multiple descriptions.

    Request body (JSON):
        { "descriptions": ["text1", "text2", ...] }

    Response (JSON):
        {
            "predictions": [
                { "description": "text1", "severity": "High", "confidence": 0.92 },
                ...
            ]
        }
    """
    data = request.get_json(silent=True) or {}
    descriptions = data.get("descriptions", [])

    if not isinstance(descriptions, list) or len(descriptions) == 0:
        return jsonify({"error": "Field 'descriptions' must be a non-empty list of strings."}), 400

    results = []
    errors = []

    for idx, desc in enumerate(descriptions):
        if not isinstance(desc, str) or not desc.strip():
            errors.append({"index": idx, "error": "Empty or non-string description skipped."})
            continue
        try:
            prediction = predict_one(desc.strip())
            results.append({
                "description": desc.strip(),
                "severity": prediction["severity"],
                "confidence": prediction["confidence"],
            })
        except Exception as exc:  # pylint: disable=broad-except
            errors.append({"index": idx, "error": str(exc)})

    response: dict = {"predictions": results}
    if errors:
        response["errors"] = errors

    logger.info("Batch predict: %d processed, %d errors", len(results), len(errors))
    return jsonify(response), 200


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------
if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", 5004))
    debug = os.getenv("FLASK_DEBUG", "false").lower() == "true"

    logger.info("Starting CareVault Severity Service on %s:%d", host, port)
    app.run(host=host, port=port, debug=debug)
