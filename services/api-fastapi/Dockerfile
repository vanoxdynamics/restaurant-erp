FROM python:3.11-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

# Install the package (hatchling needs app/ present to build).
COPY pyproject.toml ./
COPY app ./app
RUN pip install .

# Migrations and remaining files
COPY . .

RUN useradd --create-home --uid 10001 appuser
USER appuser

EXPOSE 8000

HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD curl -fsS http://localhost:8000/health/ready || exit 1

# Behind a reverse proxy, set FORWARDED_ALLOW_IPS to the proxy's address (or CIDR) when running the container; uvicorn reads it.
# Without it only 127.0.0.1 is trusted, every caller looks like the proxy and sign-in rate limits lock out everyone at once.
# Never use "*" while the API is reachable other than through the proxy: anyone could then forge their IP.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
