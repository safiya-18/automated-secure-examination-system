# QUIX

**Smart Exams. Secure Assessments.**

A secure, web-based examination platform developed using the MERN stack (MongoDB, Express.js, React.js, Node.js). Designed to provide role-based exam administration, randomized objective evaluations, proctoring event tracking, and cryptographic submission receipts.

---

## Project Structure

```text
quizz/
├── client/          # Frontend application (React + Vite)
├── server/          # Backend REST API (Node.js + Express)
├── Makefile         # Root task orchestration (dev, build, test, clean)
├── package.json     # Root devDependencies (concurrently)
├── .gitignore       # Root Git ignore rules
└── README.md        # Project overview and documentation
```

---

## Prerequisites

* [Node.js](https://nodejs.org/) (v18 or newer recommended)
* [npm](https://www.npmjs.com/) (v9 or newer)
* [Git](https://git-scm.com/)
* [MongoDB](https://www.mongodb.com/) (MongoDB Atlas URI or local MongoDB Community server)
* `make` (GNU Make on Linux/macOS, Git Bash/MSYS2 `make`, or `mingw32-make` on Windows)

---

## Environment Setup

1. Copy the example environment configuration to `server/.env`:
   ```bash
   cp server/.env.example server/.env
   ```
2. Open `server/.env` and configure the required variables:
   * `MONGODB_URI` — MongoDB Atlas connection string or local MongoDB URI
   * `JWT_SECRET` — strong random secret for JWT signing
   * `CLIENT_URL` — frontend origin (`http://localhost:5173` in development)
   * `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` — initial Super Admin credentials

3. *(Optional)* Seed the initial Super Admin account once MongoDB is reachable:
   ```bash
   npm --prefix server run seed:admin
   ```

---

## Quick Start (Makefile)

### 1. Install Dependencies
Install root, backend, and frontend dependencies:
```bash
make install
```

### 2. Start Frontend & Backend Together
Start both the Express API and Vite dev server with labeled output in a single command:
```bash
make dev
```
Press `Ctrl+C` to stop both processes cleanly.

### Application URLs
* **Frontend (React + Vite):** `http://localhost:5173`
* **Backend API (Express):** `http://localhost:5000`
* **Backend Health Check:** `GET http://localhost:5000/api/health`

```json
{
  "success": true,
  "message": "QUIX API is running smoothly",
  "timestamp": "2026-11-30T..."
}
```

---

## Available Make Commands

| Command | Description |
| :--- | :--- |
| `make help` | Display available commands and descriptions |
| `make install` | Install root, backend (`server/`), and frontend (`client/`) dependencies |
| `make dev` | Start backend and frontend simultaneously with `concurrently` |
| `make server` | Start only the Express backend (`npm --prefix server run dev`) |
| `make client` | Start only the Vite frontend (`npm --prefix client run dev`) |
| `make build` | Build the React frontend for production (`client/dist/`) |
| `make test` | Run all client and backend test suites |
| `make clean` | Remove generated frontend build output (`client/dist/`) only |

---

## Troubleshooting

* **`make` command not found on Windows PowerShell:**
  Run commands using `mingw32-make` (if MinGW is installed, e.g. `mingw32-make dev`) or run `make` inside Git Bash / WSL.
* **`ERROR: server/.env not found` or `MONGODB_URI is missing`:**
  Ensure `server/.env` exists (copied from `server/.env.example`) and defines non-empty `MONGODB_URI` and `JWT_SECRET` values.
* **`MongoDB Connection Error: connect ECONNREFUSED 127.0.0.1:27017`:**
  Verify that your local MongoDB service is running or update `MONGODB_URI` in `server/.env` with a valid MongoDB Atlas connection string (and ensure your IP is whitelisted in Atlas Network Access).
* **Port `5000` or `5173` already in use:**
  Stop any existing Node/Vite processes occupying those ports, or update `PORT` in `server/.env`.
