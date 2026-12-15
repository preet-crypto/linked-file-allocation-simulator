FROM node:20-bookworm-slim

# Install GCC to compile the C Linked File Allocation engine
RUN apt-get update && \
    apt-get install -y --no-install-recommends gcc libc6-dev && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy and compile the C program
COPY c-program ./c-program
RUN gcc -Wall -Wextra -Werror -std=c11 -O2 c-program/linked_allocation.c -o c-program/linked_allocation

# Install Node.js backend dependencies
COPY backend/package*.json ./backend/
RUN npm --prefix backend install --omit=dev

# Copy backend and frontend source
COPY backend ./backend
COPY frontend ./frontend

# Ensure runtime state directory exists
RUN mkdir -p /app/backend/data

ENV PORT=3000
EXPOSE 3000

CMD ["node", "backend/server.js"]
