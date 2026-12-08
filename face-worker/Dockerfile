FROM python:3.11-slim

# The libraries OpenCV needs, and a compiler for InsightFace.
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

RUN useradd --create-home worker
USER worker
# Download the model while building, so the worker can start right away.
RUN python -c "from insightface.app import FaceAnalysis; FaceAnalysis(name='buffalo_l', allowed_modules=['detection', 'recognition'])"

COPY worker.py .
CMD ["python", "worker.py"]
