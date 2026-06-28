FROM python:3.10-slim

WORKDIR /app

# System dependencies required by OpenCV and MediaPipe
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        libgl1 \
        libglib2.0-0 && \
    rm -rf /var/lib/apt/lists/*

# Install Python dependencies first (layer caching)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy service source
COPY . .

# Mount point for model files (override at runtime with -v or compose volume)
# The app resolves MODEL_BASE at ../../models/handsos relative to /app,
# so in Docker you must mount the models directory accordingly:
#   docker run -v /host/path/to/models:/models handsos-service
# and set MODEL_BASE env var if needed, or use compose volumes.

# Create evidence directory
RUN mkdir -p evidence

ENV PYTHONUNBUFFERED=1

EXPOSE 5002

CMD ["python", "app.py"]
