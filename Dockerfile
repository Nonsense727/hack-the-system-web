# API + dashboard server for any container host (Hugging Face Spaces, Render, Railway, Fly.io, ...).
# The data bundle (data/v1, committed and synced by CI) is baked into the image.
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir "duckdb>=1.1"
COPY server server
COPY web web
COPY queries queries
COPY contract contract
COPY data/v1 data/v1
ENV PORT=7860
EXPOSE 7860
CMD ["sh", "-c", "exec python -m server --host 0.0.0.0 --port ${PORT}"]
