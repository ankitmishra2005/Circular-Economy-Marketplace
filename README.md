# Recycle Listings (Minimal Full-Stack)

This is a minimal full-stack web application that lists recyclable materials from generators and recyclers.

Features
- REST API to list/add/update/delete materials
- JSON file persistence (data/db.json)
- Responsive single-page frontend (works on mobile browsers)

Quick start

1. Install dependencies

```bash
cd recycle-app
npm install
```

2. Run server

```bash
npm start
# or for development with auto-reload (if you installed dev deps)
npm run dev
```

Open http://localhost:3000 in your browser. The client is served from `/client/index.html`.

MongoDB setup

This project now uses MongoDB (Mongoose) for persistence. By default it connects to `mongodb://localhost:27017/recycle_app`.

To run locally:

```bash
# start a local MongoDB (example using Docker)
docker run --name recycle-mongo -p 27017:27017 -d mongo:6

# then start the app
MONGODB_URI="mongodb://localhost:27017/recycle_app" npm start
```

On first run the server will migrate any existing records from `data/db.json` into MongoDB if the collection is empty.

API

Matches
- `POST /api/matches` — find matches for a listing: send `{ id: "materialId", maxResults: 5 }` in the JSON body. Returns an array of `{ material, score }` ordered by best match.

Provenance ledger (blockchain-inspired)
- `GET /api/provenance/:id` — returns an array of provenance events for the material.
- `POST /api/provenance/:id` — append a new provenance event. Body example:

```json
{
	"type": "transferred",
	"actor": "Collector Co.",
	"location": "Nairobi",
	"notes": "Collected from site A"
}
```

Each event includes a `hash` and `prevHash` forming an auditable chain.

Transactions / TRN
- `POST /api/transactions` — create a transaction and append the same event to multiple materials. Body example:

```json
{
	"materialIds": ["materialId1","materialId2"],
	"type": "transferred",
	"actor": "Collector Co.",
	"location": "Nairobi",
	"notes": "Batch transfer"
TRN generation on registration
- `POST /api/materials` now auto-generates a `trnId` for the created listing and also appends an initial provenance event of type `registered` containing the same `trnId`. The created material returned from the API includes the `trnId` and the initial event.
}
```

Response includes a generated `trnId`. Use `GET /api/transactions/:trnId` to retrieve all events associated with that transaction.

Propagating TRN from single provenance POST
- `POST /api/provenance/:id` now accepts `relatedMaterialIds` (array) and will append the same event (with a shared `trnId`) to all provided materials plus the primary material `:id`. Example:

```json
{
	"type": "transferred",
	"actor": "Collector Co.",
	"location": "Nairobi",
	"notes": "Batch transfer",
	"relatedMaterialIds": ["matId1","matId2"]
}
```

The response will include the created events and the shared `trnId`.


Notes
- This is a small prototype. For production, swap to a real DB and add auth.
