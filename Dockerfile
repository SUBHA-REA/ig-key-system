FROM node:24-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY verifier/requirements.txt ./verifier/requirements.txt
RUN pip3 install --no-cache-dir --break-system-packages -r ./verifier/requirements.txt

COPY package.json tsconfig.json ./
COPY src ./src
COPY public ./public
COPY verifier ./verifier

ENV PORT=3000
ENV HOST=0.0.0.0
EXPOSE 3000

CMD ["node", "--env-file-if-exists=.env", "src/server.ts"]
