# CareVault Safety Platform – Startup Guide

This document preserves the progress of our recent modifications and provides the exact sequence of commands to run the CareVault Women & Child Safety Platform from a fresh reboot.

## Overview of Fixes & Progress Saved
1. **Dynamic Port API Routing**: Corrected frontend connection paths in [index.html](file:///C:/ML/CM-Visit/CareVault/apps/authority/index.html) and [api.js](file:///C:/ML/CM-Visit/CareVault/apps/authority/js/api.js) to dynamically route API requests to port `3001` and camera streams to port `5002` when accessed directly via dev ports (`8080` / `8081`).
2. **Login Joi Validation Fix**: Omitted the redundant `authority_type` from the frontend login request body, resolving the Joi schema validation block without requiring backend container recompiles.
3. **Checkauth Casing Normalization**: Normalized authority type checks to lowercase inside `checkAuth` in [api.js](file:///C:/ML/CM-Visit/CareVault/apps/authority/js/api.js), resolving immediate dashboard redirection loops.
4. **Database compatibility layer**: Appended columns (`location_name`, `camera_id`, `victim_age_range`) and synchronization triggers directly into [schema.sql](file:///C:/ML/CM-Visit/CareVault/shared/db/schema.sql) to prevent 500 query failures.
5. **Real-time Alerting**: Re-aligned Socket.IO event namespaces (`new-sos-alert`, `new-report`, and `join-police-dashboard` room subscription) between the backend and [police.html](file:///C:/ML/CM-Visit/CareVault/apps/authority/police.html).
6. **Local HandSOS Webcam Streaming**: Integrated `X-Internal-Key` headers in [app.py](file:///C:/ML/CM-Visit/CareVault/services/handsos-service/app.py) to authorize alert submissions, set a 5-second hold validation threshold and a 15-second cooldown limit, and configured the dashboard to display the live overlays and frame captures directly from the host.

---

## Complete Project Startup Sequence

Execute the following step to start the platform from a completely clean state:

### Step 1: Automated Fullstack Startup
Open a command prompt in the project root (`c:\ML\CM-Visit\CareVault`) and run the new unified startup script:
```cmd
start_carevault.bat
```
*This automatic launcher script starts all Docker containers, seeds the PostgreSQL database, automatically stops the containerized handsos container to free up port 5002, and spins up the local Python HandSOS webcam streaming service in a separate window.*

---

## Testing & Verification Flow

Once everything is running, verify the setup by following this flow:

### 1. File a Citizen Report
- Go to the User Platform: `http://localhost:8081` (or `http://localhost/` via proxy).
- Click **Report** -> Select **Anonymous Report** or **Non-Anonymous Report**.
- Enter incident details and click **Submit**. Save the generated `Report ID` (e.g. `CV-YYYYMMDD-XXXXXX`).
- Go to the **Track Report** page, enter the `Report ID` and verify that the status is successfully loaded.

### 2. Monitor CCTV & Test SOS Hand Gesture
- Go to the Authority Dashboard: `http://localhost:8080/index.html` (or `http://localhost/authority/`).
- Log in with the test credentials:
  - **Email**: `police@carevault.gov.in`
  - **Password**: `Police@123`
  - **Type**: select `Police`
- Go to the **CCTV Feed** section in the sidebar.
- Click on the camera named **Women Safety Zone - Local Dev** (Stream URL `0`).
- Click **▶ Start Stream**. You will see your webcam feed with the live MediaPipe landmark outline overlay.
- Hold the **HELP gesture** (the open/close SOS sign) in front of the camera:
  - You will see the progress count: `SOS HOLD: 1.0s ... 5.0s`.
  - Once held for **5 seconds**, a desktop Toast alert appears, and the warning banner updates.
  - The feed will show `COOLDOWN: 15.0s` counting down.
- Click the **Live Alerts** tab in the sidebar. You will see the alert card complete with the **exact thumbnail frame** captured during the HELP gesture. Click **Review** to see the full screenshot.
