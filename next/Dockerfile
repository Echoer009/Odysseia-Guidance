# bot、web、迁移脚本共用一个镜像，compose 里用不同 command 启动。
FROM oven/bun:1.3-debian

# 合影墙导出图里的中文名字需要 CJK 字体
RUN apt-get update \
  && apt-get install -y --no-install-recommends fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile

ENV NODE_ENV=production
