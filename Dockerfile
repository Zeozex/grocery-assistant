FROM node:22-bookworm-slim

WORKDIR /app

# FFmpeg decodes browser audio; Python runs the local faster-whisper model.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY requirements-speech.txt ./
RUN pip3 install --no-cache-dir --break-system-packages -r requirements-speech.txt

COPY package.json ./
RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
# Use tiny on memory-constrained Render instances to avoid restarts during model load.
ENV WHISPER_MODEL_SIZE=tiny
ENV WHISPER_CPU_THREADS=2

EXPOSE 3000

CMD ["sh", "-c", "python3 -m uvicorn speech_service:app --host 127.0.0.1 --port 8000 & exec node server.js"]
