# AWS SAA-C03 Online Test (Vercel + MongoDB Atlas)

Full-stack online test platform built from `AWS-SAA-C03-Online-Test-Pro.html` with a Node.js backend for **Vercel Serverless Functions** and **MongoDB Atlas**, including an **Admin Login** and one-click **Excel (`.xlsx`) export** of all student records.

## Project Structure

- `public/index.html` — Frontend HTML/CSS/JS (question bank and answer keys are removed from browser source)
- `api/index.js` — Vercel Serverless Function handling all `/api/*` endpoints
- `lib/db.js` — Cached MongoDB Atlas client & index setup
- `lib/auth.js` — `scrypt` password hashing & signed `HttpOnly` cookie sessions
- `lib/exam.js` — Question loader, test slicing, grading, and auto-submit sweep
- `lib/excel.js` — Multi-sheet `.xlsx` Excel workbook generator (`Students Summary`, `All Attempts`, `Test-wise Summary`, `Date-wise Summary`)
- `data/questions.json` — Server-side question bank (1,090 questions)
- `server.js` — Local development server (`npm start`)
- `vercel.json` — Routes `/api/*` to `api/index.js` and bundles `data/questions.json`

## 1. Set Up MongoDB Atlas (Free Tier)

1. Create a free cluster at [MongoDB Atlas](https://www.mongodb.com/atlas).
2. Under **Database Access**, create a database user with **Read and write to any database** permissions.
3. Under **Network Access**, add IP address `0.0.0.0/0` (required so Vercel's dynamic serverless IPs can connect).
4. Click **Connect → Drivers** and copy your connection string:
   ```text
   mongodb+srv://<username>:<password>@<cluster>.mongodb.net/?retryWrites=true&w=majority
   ```

## 2. Deploy to Vercel (Frontend + Backend Together)

1. Push this folder to GitHub (or deploy directly with `npx vercel`).
2. In your Vercel project → **Settings → Environment Variables**, add:
   - `MONGODB_URI` — Your MongoDB Atlas connection string
   - `MONGODB_DB` — `aws_saa_c03` (optional)
   - `AUTH_SECRET` — A long random string for signing session cookies
   - `ADMIN_USER` — Initial admin username (default: `admin`)
   - `ADMIN_PASS` — Initial admin password (default: `admin@123`)
3. Deploy! Vercel serves `public/index.html` at `/` and routes `/api/*` to `api/index.js`.

## 3. Admin Login & Excel Export

1. Open your deployed site and click **Admin login** (or visit `/#/admin-login`).
2. Sign in with `ADMIN_USER` / `ADMIN_PASS` (default `admin` / `admin@123` — change this immediately via **Admin password** in the dashboard).
3. Click **Extract All Student Records (Excel)** to download a `.xlsx` workbook containing:
   - **Students Summary** (all registered students, attempts, average %, best %, last attempt)
   - **All Attempts** (every submitted test with date, time, score, correct/wrong/skipped, duration)
   - **Test-wise Summary**
   - **Date-wise Summary**
4. If you have older records from the offline HTML file, click **Backup / Import** to import the legacy `.json` backup directly into MongoDB Atlas.

## Local Development & Testing

```bash
npm test      # Runs end-to-end API + Excel export verification (in-memory DB)
cp .env.example .env
# Fill in MONGODB_URI and AUTH_SECRET in .env
npm start     # Starts http://localhost:3000
```
# AWS_training
