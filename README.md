# 🛡️ CareVault: Women & Child Safety Platform

![Python 3.10](https://img.shields.io/badge/Python-3.10%20%7C%203.11-3776AB?style=for-the-badge&logo=python&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=for-the-badge&logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=for-the-badge&logo=docker&logoColor=white)

---

## 🗂️ Complete File Structure

```
CareVault/
├── models/                         ← EXISTING ML MODELS (do not modify)
│   ├── handsos/                    ← TF + MediaPipe gesture model
│   └── severity/                   ← scikit-learn severity model
├── services/
│   ├── handsos-service/            ← Python 3.10 isolated microservice
│   │   ├── app.py
│   │   ├── requirements.txt        ← PINNED versions
│   │   ├── Dockerfile
│   │   └── .env.example
│   └── severity-service/           ← Python 3.11 REST API
│       ├── app.py
│       ├── requirements.txt
│       ├── Dockerfile
│       └── .env.example
├── backend/                        ← Node.js Express API + Socket.IO
│   ├── src/
│   │   ├── app.js
│   │   ├── config/
│   │   │   ├── db.js               ← PostgreSQL pool
│   │   │   └── redis.js
│   │   ├── middleware/
│   │   │   └── auth.js             ← JWT + RBAC
│   │   └── routes/
│   │       ├── auth.js
│   │       ├── reports.js
│   │       ├── tracking.js
│   │       ├── alerts.js
│   │       ├── heatmap.js
│   │       ├── authority.js
│   │       └── internal.js
│   ├── package.json
│   └── .env.example
├── apps/
│   ├── authority/                  ← Police + NGO dashboards (HTML/CSS/JS)
│   │   ├── index.html              ← Login page
│   │   ├── police.html             ← Police operations center
│   │   ├── ngo.html                ← NGO support dashboard
│   │   ├── css/style.css
│   │   └── js/api.js
│   └── user/                       ← Citizen platform (HTML/CSS/JS)
│       ├── index.html              ← Home + Rights awareness
│       ├── report.html             ← FIR-style reporting + voice
│       ├── track.html              ← Report tracking
│       ├── css/style.css
│       └── js/app.js
├── shared/
│   └── db/
│       ├── schema.sql              ← PostgreSQL schema + seed data
│       └── migrations/
│           └── 001_initial_schema.sql
├── infra/
│   ├── docker-compose.yml
│   ├── nginx.conf
│   └── redis/
│       └── redis.conf
└── README.md
```

---

## ⚡ Quick Start — Choose Your Method

---

## METHOD A: Docker (Recommended — One Command)

### Prerequisites
- Docker Desktop installed and running
- Docker Compose v2.x

### Step 1 — Copy Environment Files

**Windows (PowerShell):**
```powershell
cd C:\ML\CM-Visit\CareVault

copy services\handsos-service\.env.example  services\handsos-service\.env
copy services\severity-service\.env.example services\severity-service\.env
copy backend\.env.example                   backend\.env
```

**Linux / macOS:**
```bash
cd ~/CareVault

cp services/handsos-service/.env.example  services/handsos-service/.env
cp services/severity-service/.env.example services/severity-service/.env
cp backend/.env.example                   backend/.env
```

### Step 2 — Start All Services
```bash
docker-compose -f infra/docker-compose.yml up -d --build
```
> ⏳ First run downloads images and compiles TensorFlow layers — allow 5–10 minutes.

### Step 3 — Initialize Database
```bash
docker exec -i carevault_postgres psql -U postgres -d carevault < shared/db/schema.sql
```

### Step 4 — Verify All Services Are Up
```bash
docker-compose -f infra/docker-compose.yml ps
```
All services should show `healthy` or `running`.

### Step 5 — Open the Apps
| App | URL |
|-----|-----|
| **User Platform** | http://localhost or http://localhost:8081 |
| **Authority Dashboard** | http://localhost/authority or http://localhost:8080 |
| **Backend API Health** | http://localhost:3001/health |
| **HandSOS Status** | http://localhost:5002/api/status |
| **Severity Health** | http://localhost:5004/health |

---

## METHOD B: Manual Setup (No Docker)

Run each service in a separate terminal window.

---

### Terminal 1 — PostgreSQL + Redis

Make sure PostgreSQL 15 and Redis 7 are installed locally, then:

```bash
# Start Redis (Windows - if installed)
redis-server

# Create PostgreSQL database
psql -U postgres -c "CREATE DATABASE carevault;"

# Apply schema + seed data
psql -U postgres -d carevault -f shared/db/schema.sql
```

---

### Terminal 2 — HandSOS Service ⚠️ MUST use Python 3.10

> **Critical:** TensorFlow 2.19.0 and MediaPipe 0.10.21 are compiled specifically for Python 3.10. Any other version will fail to install.

**Windows (PowerShell):**
```powershell
cd C:\ML\CM-Visit\CareVault\services\handsos-service

# Create Python 3.10 venv (make sure py 3.10 is installed)
py -3.10 -m venv venv

# Activate
.\venv\Scripts\Activate.ps1

# Install dependencies
pip install --upgrade pip
pip install -r requirements.txt

# Copy and configure .env
copy .env.example .env

# Run service
python app.py
```

**Linux / macOS:**
```bash
cd services/handsos-service

python3.10 -m venv venv
source venv/bin/activate

pip install --upgrade pip
pip install -r requirements.txt

cp .env.example .env

python app.py
```

✅ HandSOS service running at **http://localhost:5002**

---

### Terminal 3 — Severity Service

**Windows (PowerShell):**
```powershell
cd C:\ML\CM-Visit\CareVault\services\severity-service

python -m venv venv
.\venv\Scripts\Activate.ps1

pip install --upgrade pip
pip install -r requirements.txt

copy .env.example .env
python app.py
```

**Linux / macOS:**
```bash
cd services/severity-service

python3 -m venv venv
source venv/bin/activate

pip install --upgrade pip
pip install -r requirements.txt

cp .env.example .env
python app.py
```

✅ Severity service running at **http://localhost:5004**

---

### Terminal 4 — Backend API

**Windows (PowerShell):**
```powershell
cd C:\ML\CM-Visit\CareVault\backend

npm install

copy .env.example .env
# Edit .env with your PostgreSQL password and a strong JWT_SECRET

npm run dev
```

**Linux / macOS:**
```bash
cd backend

npm install

cp .env.example .env
# Edit .env — set DB_PASSWORD and JWT_SECRET

npm run dev
```

✅ Backend API running at **http://localhost:3001**

---

### Terminal 5 — Open Frontend Apps

**Option A — Open files directly in browser (simplest):**
```
# User Platform
Open: C:\ML\CM-Visit\CareVault\apps\user\index.html

# Authority Dashboard
Open: C:\ML\CM-Visit\CareVault\apps\authority\index.html
```

**Option B — Serve with Node.js (recommended for full functionality):**
```powershell
# User Platform (new terminal)
npx serve C:\ML\CM-Visit\CareVault\apps\user -p 8081

# Authority Dashboard (another terminal)
npx serve C:\ML\CM-Visit\CareVault\apps\authority -p 8080
```

**Option C — Python HTTP server:**
```bash
# User Platform
python -m http.server 8081 --directory apps/user

# Authority Dashboard
python -m http.server 8080 --directory apps/authority
```

✅ User Platform at **http://localhost:8081**
✅ Authority Dashboard at **http://localhost:8080**

---

## 🔑 Test Credentials

| Role | Email | Password |
|------|-------|----------|
| **Police** | `police@carevault.gov.in` | `Police@123` |
| **NGO** | `ngo@carevault.org.in` | `NGO@123` |

> These are seeded by `shared/db/schema.sql`. Passwords in the DB are bcrypt-hashed.

---

## 🧪 Quick API Tests (curl)

### Health Checks
```bash
# Backend
curl http://localhost:3001/health

# Severity Service
curl http://localhost:5004/health

# HandSOS Service
curl http://localhost:5002/api/status
```

### Test Severity Prediction
```bash
curl -X POST http://localhost:5004/api/predict \
  -H "Content-Type: application/json" \
  -d '{"description": "A woman was attacked near the railway station at night"}'
```

### Authority Login
```bash
curl -X POST http://localhost:3001/api/auth/authority/login \
  -H "Content-Type: application/json" \
  -d '{"email": "police@carevault.gov.in", "password": "Police@123"}'
```

### Submit Anonymous Report
```bash
curl -X POST http://localhost:3001/api/reports/submit \
  -H "Content-Type: application/json" \
  -d '{
    "report_type": "ANONYMOUS",
    "incident_type": "Sexual Harassment",
    "description": "A woman was followed and harassed near the market at 7pm",
    "incident_location": "Gandhi Market, Mumbai"
  }'
```

### Track a Report
```bash
# Replace CV-20260618-000001 with the report_id returned above
curl http://localhost:3001/api/track/CV-20260618-000001
```

### Start CCTV Stream (HandSOS)
```bash
# Using webcam device 0
curl -X POST http://localhost:5002/api/stream/start \
  -H "Content-Type: application/json" \
  -d '{"device": 0, "camera_id": "CAM-LOCAL-01"}'

# Using RTSP URL
curl -X POST http://localhost:5002/api/stream/start \
  -H "Content-Type: application/json" \
  -d '{"stream_url": "rtsp://192.168.1.100:554/stream", "camera_id": "CAM-01"}'
```

### View CCTV Stream (in browser)
```
http://localhost:5002/api/stream/feed
```

---

## 🌐 All API Routes

### Auth (`/api/auth`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| POST | `/api/auth/user/register` | None | Register citizen |
| POST | `/api/auth/user/login` | None | Citizen login |
| POST | `/api/auth/authority/login` | None | Police/NGO login |
| GET | `/api/auth/me` | JWT | Current user info |
| POST | `/api/auth/refresh` | JWT | Refresh token |

### Reports (`/api/reports`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| POST | `/api/reports/submit` | Optional | Submit report (anonymous OK) |
| GET | `/api/reports` | Authority JWT | List all reports |
| GET | `/api/reports/:id` | Authority JWT | Report detail |
| PATCH | `/api/reports/:id/status` | Authority JWT | Update status |
| PATCH | `/api/reports/:id/assign` | Police JWT | Assign officer |
| GET | `/api/reports/stats` | Authority JWT | Dashboard stats |

### Tracking (`/api/track`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| GET | `/api/track/:reportId` | None | Public status lookup |

### Alerts (`/api/alerts`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| GET | `/api/alerts` | Police JWT | List SOS alerts |
| GET | `/api/alerts/:id` | Police JWT | Alert detail |
| PATCH | `/api/alerts/:id/status` | Police JWT | Update alert status |
| POST | `/api/internal/sos-alert` | Internal Key | HandSOS → Backend push |

### Heatmap (`/api/heatmap`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| GET | `/api/heatmap/incidents` | None | Incident coordinates |
| GET | `/api/heatmap/alerts` | Police JWT | SOS alert coordinates |

### Authority (`/api/authority`)
| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| GET | `/api/authority/dashboard` | Authority JWT | Dashboard stats |
| GET | `/api/authority/list` | Police JWT | List all authorities |
| GET | `/api/authority/cameras` | Police JWT | CCTV camera list |
| POST | `/api/authority/cameras` | Police JWT | Register new camera |

### HandSOS Service (`:5002`)
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/health` | Health check |
| GET | `/api/status` | Service + model status |
| POST | `/api/stream/start` | Start CCTV stream |
| POST | `/api/stream/stop` | Stop stream |
| GET | `/api/stream/feed` | MJPEG video stream |
| GET | `/api/alerts` | Recent SOS detections |
| GET | `/api/alerts/<id>` | Single alert detail |

### Severity Service (`:5004`)
| Method | Route | Description |
|--------|-------|-------------|
| GET | `/health` | Health check |
| POST | `/api/predict` | Single severity prediction |
| POST | `/api/batch-predict` | Batch predictions |

---

## 🔁 Real-Time Alert Flow

```
CCTV Camera (RTSP / Webcam)
        │
        ▼
HandSOS Service (Python 3.10)
  • Capture frame (every 3rd frame)
  • MediaPipe hand detection
  • TFLite keypoint classification
  • HELP gesture: 5+ consecutive frames
        │
        ├─── Save evidence JPEG → ./evidence/{uuid}.jpg
        ├─── POST /api/internal/sos-alert → Backend
        └─── Publish to Redis channel 'handsos:alerts'
                │
                ▼
        Backend (Node.js)
          • Insert into sos_alerts table
          • Emit 'new_sos_alert' via Socket.IO
                │
                ▼
        Police Dashboard (Browser)
          • Real-time alert popup
          • Alert feed updates
          • Evidence image visible
```

---

## 📊 Report Submission Flow

```
User submits form (anonymous or non-anonymous)
        │
        ▼
Backend API
  1. Validate inputs (Joi)
  2. Fraud detection (Redis: check duplicate IP/5min)
  3. POST → severity-service: predict severity
  4. Generate rule-based AI summary
  5. Generate Report ID: CV-YYYYMMDD-XXXXXX
  6. Insert into reports + ai_summaries + report_status_updates tables
  7. Emit 'new_report' via Socket.IO to authority dashboard
        │
        ▼
  Response: { report_id, severity, status: "Submitted" }
        │
        ▼
User tracks report via /track/{report_id}
```

---

## 🔐 Environment Variables

### `backend/.env`
```env
PORT=3001
NODE_ENV=development
DB_HOST=localhost
DB_PORT=5432
DB_NAME=carevault
DB_USER=postgres
DB_PASSWORD=carevault_pass
REDIS_URL=redis://localhost:6379
JWT_SECRET=change_this_to_a_long_random_secret_minimum_32_chars
JWT_EXPIRES_IN=7d
HANDSOS_SERVICE_URL=http://localhost:5002
SEVERITY_SERVICE_URL=http://localhost:5004
INTERNAL_API_KEY=internal_secret_key_change_this
EVIDENCE_IMAGES_PATH=../services/handsos-service/evidence
```

### `services/handsos-service/.env`
```env
REDIS_URL=redis://localhost:6379
HOST=0.0.0.0
PORT=5002
FRAME_SKIP=3
HELP_THRESHOLD=5
EVIDENCE_DIR=./evidence
ALERT_BACKEND_URL=http://localhost:3001/api/internal/sos-alert
```

### `services/severity-service/.env`
```env
HOST=0.0.0.0
PORT=5004
FLASK_DEBUG=false
```

---

## 🐳 Docker Commands Reference

```bash
# Start all services in background
docker-compose -f infra/docker-compose.yml up -d

# Start and show all logs
docker-compose -f infra/docker-compose.yml up

# View all service logs
docker-compose -f infra/docker-compose.yml logs -f

# View logs for a specific service
docker-compose -f infra/docker-compose.yml logs -f backend
docker-compose -f infra/docker-compose.yml logs -f handsos-service
docker-compose -f infra/docker-compose.yml logs -f severity-service

# Restart a single service
docker-compose -f infra/docker-compose.yml restart backend

# Rebuild after code changes
docker-compose -f infra/docker-compose.yml build backend
docker-compose -f infra/docker-compose.yml up -d backend

# Stop all (keep data)
docker-compose -f infra/docker-compose.yml stop

# Stop and remove containers (keep volumes/data)
docker-compose -f infra/docker-compose.yml down

# Full reset — removes all data
docker-compose -f infra/docker-compose.yml down -v

# Open PostgreSQL shell
docker exec -it carevault_postgres psql -U postgres -d carevault

# Open Redis CLI
docker exec -it carevault_redis redis-cli

# Re-apply schema
docker exec -i carevault_postgres psql -U postgres -d carevault < shared/db/schema.sql
```

---

## 🛠️ Troubleshooting

### HandSOS service won't install TensorFlow
```
pip install fails with "No matching distribution found"
```
**Fix:** Ensure you are using **exactly Python 3.10.x** (not 3.11, not 3.9).
```bash
python --version   # Must say 3.10.x
py -3.10 --version # Windows: use py launcher
```

### Backend cannot connect to PostgreSQL
```
Error: connect ECONNREFUSED 127.0.0.1:5432
```
**Fix:** Check `backend/.env` — set correct `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`.

### Authority login redirects to wrong dashboard
The login page reads `authority_type` from the JWT response. Make sure the seed data in `schema.sql` was applied:
```bash
psql -U postgres -d carevault -f shared/db/schema.sql
```

### Port conflicts
| Service | Default Port | Change In |
|---------|-------------|-----------|
| Backend | 3001 | `backend/.env` → PORT |
| HandSOS | 5002 | `handsos-service/.env` → PORT |
| Severity | 5004 | `severity-service/.env` → PORT |
| PostgreSQL | 5432 | `infra/docker-compose.yml` |
| Redis | 6379 | `infra/docker-compose.yml` |
| User App | 8081 | serve command or docker-compose |
| Authority App | 8080 | serve command or docker-compose |

### Heatmap shows blank map
- Ensure Backend is running (`curl http://localhost:3001/health`)
- Submit at least one report with location coordinates first

### Socket.IO alerts not appearing
- Check that backend has `REDIS_URL` set and Redis is running
- Check browser console for WebSocket errors
- Ensure the Police dashboard page is logged in and connected

---

## 🔒 Security Notes

- All passwords are bcrypt-hashed (10+ rounds)
- JWT tokens expire in 7 days
- Anonymous reports: **zero identity stored**
- ID documents are SHA-256 hashed — original never persisted
- Rate limiting: 100 requests per 15-minute window per IP
- All SQL queries are parameterized (no injection risk)
- CORS restricted to frontend origins only
- Internal service communication uses `X-Internal-Key` header

---

Built with care to protect women and children. **CareVault** — Because every life deserves to feel safe. 🛡️
