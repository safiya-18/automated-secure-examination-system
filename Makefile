.DEFAULT_GOAL := help
.PHONY: help install dev server client build test clean check-env

help:
	@echo QUIX - Smart Exams. Secure Assessments. - Available Commands:
	@echo.
	@echo   make install   Install root, backend, and frontend dependencies separately
	@echo   make dev       Start Express backend and Vite frontend simultaneously
	@echo   make server    Start only the Express backend (dev mode)
	@echo   make client    Start only the React/Vite frontend (dev mode)
	@echo   make build     Build the React frontend for production
	@echo   make test      Run all client and backend test suites
	@echo   make clean     Remove generated frontend build output (client/dist)
	@echo   make help      Display this help message

check-env:
	@node -e "const fs=require('fs'); if(!fs.existsSync('server/.env')){console.error('ERROR: server/.env not found. Copy server/.env.example to server/.env and configure MONGODB_URI and JWT_SECRET.'); process.exit(1);} const env=fs.readFileSync('server/.env','utf8'); if(!/^MONGODB_URI=.+/m.test(env)){console.error('ERROR: MONGODB_URI is missing or empty in server/.env.'); process.exit(1);} if(!/^JWT_SECRET=.+/m.test(env)){console.error('ERROR: JWT_SECRET is missing or empty in server/.env.'); process.exit(1);}"

install:
	npm install
	npm --prefix server install
	npm --prefix client install

dev: check-env
	npx concurrently --names "BACKEND,FRONTEND" --prefix-colors "cyan,magenta" --kill-others "npm --prefix server run dev" "npm --prefix client run dev"

server: check-env
	npm --prefix server run dev

client:
	npm --prefix client run dev

build:
	npm --prefix client run build

test:
	npm --prefix client test
	@node -e "const {execSync}=require('child_process'); const suites=['test:models','test:auth','test:quiz:service','test:quiz:middleware','test:quiz:parser','test:quiz:randomization','test:quiz:controller','test:question:controller','test:quiz:routes','test:exam:middleware','test:exam:entry','test:exam:answers','test:exam:submit','test:exam:results']; for(const s of suites){execSync('npm --prefix server run '+s,{stdio:'inherit'});}"

clean:
	@node -e "require('fs').rmSync('client/dist',{recursive:true,force:true}); console.log('Removed client/dist');"
