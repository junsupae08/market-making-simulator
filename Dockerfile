# --- build the React frontend ---
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npx vite build

# --- python API that also serves the built SPA ---
FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
COPY backend/native backend/native
# the compiler is only needed to build the C++ kernel, so drop it in the same layer
RUN apt-get update && apt-get install -y --no-install-recommends g++ \
    && cd backend && pip install --no-cache-dir -r requirements.txt \
    && apt-get purge -y --auto-remove g++ && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY backend/ backend/
COPY ledger/ ledger/
COPY --from=web /web/dist frontend/dist
RUN mkdir -p data
ENV PORT=8000
WORKDIR /app/backend
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --timeout-graceful-shutdown 3"]
