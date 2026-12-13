FROM python:3.11-slim-bookworm

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app/ai-layer

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    build-essential \
    python3-dev \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY ai-layer/requirements.txt /app/ai-layer/requirements.txt
RUN pip install --no-cache-dir -r /app/ai-layer/requirements.txt

COPY ai-layer /app/ai-layer
RUN mkdir -p /app/backend/workspaces /app/ai-layer/chroma_db

WORKDIR /app/ai-layer
EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
