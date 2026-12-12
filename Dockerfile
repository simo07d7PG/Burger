# 버거 타운 온라인 서버: 정적 게임(dist) + WebSocket(/ws)을 한 포트로 제공합니다.
# Fly.io·Render·Railway 등 Docker를 받는 곳이면 그대로 올라갑니다. 방은 메모리에 있으니 인스턴스는 1대로 둡니다.
FROM node:22-slim
WORKDIR /app
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build
ENV PORT=8080
EXPOSE 8080
CMD ["npm", "start"]
