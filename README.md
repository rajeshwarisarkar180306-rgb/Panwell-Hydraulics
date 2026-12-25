# Panwell Hydraulics — Shop Floor & Stock Control MVP

Zero-dependency MVP web application for **Panwell Hydraulics** built on **Node.js 22 (`http` + built-in `node:sqlite`)** and Vanilla HTML/CSS/JS. Tracks raw material stock with hierarchical categories & custom variant specs (e.g., Motors 1–50 HP, custom tank sizes, manifolds `01`/`03`/`04`/`06`), reorder alerts, machine & employee progress across all 14 shop-floor stations, structured delay reasons, and dispatch-ready Powerpacks & Cylinders.

## Requirements

- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` — no `npm install` or native build needed)

## Quick Start

```bash
git clone https://github.com/rajeshwarisarkar180306-rgb/Panwell-Hydraulics.git
cd Panwell-Hydraulics
npm start
```

Open `http://localhost:4173` in your browser. The SQLite database (`data/panwell.db`) is automatically created and seeded on first startup.

To use a different port:

```bash
PORT=3000 npm start
```

To reset the database back to clean Panwell sample data at any time:

```bash
npm run seed
```

## Included Screens

1. **Owner Dashboard** — KPI cards for Low/Critical Stock, Orders Due Soon, Active Machines, and Ready to Dispatch (Powerpacks & Cylinders), plus a Reorder Alerts banner.
2. **Stock & Inventory** — Hierarchical category tree + variants table, Quick Add / Custom Spec builder (HP 1–50 presets, mount types, indefinite tank sizes, dynamic key-value specs), GRN Stock-In, Stock-Out, threshold editor, manual `Needs Reorder` flag, and movement audit ledger.
3. **Machines & Employee Progress** — All 14 stations: `M1TR 1–2`, `CNC 1–2`, `LATHE 1–6`, `SURFACE GRINDER`, `FABRICATION`, and `ASSEMBLY ONGOING` (*Powerpack*, *Cylinders*), with required delay reasons when marked `Delayed`.
4. **Ready to Dispatch** — Queue of completed Powerpacks and Cylinders with challan/ref confirmation and dispatched history.
5. **Reorder Alerts** — Auto-calculated list combining low/out-of-stock thresholds, upcoming assembly demand, and manual flags, with pending PO tracking, **Copy Order List**, and **Export CSV**.

## MVP Role Switcher

Use the **Viewing As (Role)** switcher in the sidebar to switch between:
- **Owner** (`Mr. Rajesh Deshmukh`) — Full overview
- **Supervisor** (`Suresh Yadav`) — Machines, progress & delays
- **Storekeeper** (`Prakash Jadhav`) — GRN stock-in, stock-out & reorder alerts

## Folder Structure

```text
├── package.json
├── server.js          # HTTP server, static hosting & API router
├── data/
│   └── panwell.db     # Auto-generated local SQLite DB (gitignored)
├── src/
│   ├── db.js          # Schema & WAL connection (node:sqlite)
│   ├── seed.js        # Idempotent Panwell Hydraulics seed data
│   ├── api.js         # REST endpoints
│   └── utils.js       # Helpers (JSON, CSV, stock status)
└── public/
    ├── index.html     # App shell
    ├── styles.css     # High-contrast industrial CSS
    ├── api.js         # Fetch client
    └── app.js         # Screens, modals & interactions
```
