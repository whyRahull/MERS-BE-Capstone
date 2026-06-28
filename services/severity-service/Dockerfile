FROM python:3.11-slim

WORKDIR /app

# Install dependencies first (cached layer)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application source
COPY . .

# Ensure Python output is sent straight to stdout/stderr (no buffering)
ENV PYTHONUNBUFFERED=1

EXPOSE 5004

CMD ["python", "app.py"]
