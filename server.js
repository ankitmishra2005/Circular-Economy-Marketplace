require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bodyParser = require('body-parser');
const cors = require('cors');
const nodemailer = require('nodemailer');
const mongoose = require('mongoose');
// Optional Twilio client for WhatsApp/SMS notifications
let twilioClient = null;
let TWILIO_WHATSAPP_FROM = process.env.TWILIO_WHATSAPP_FROM;
let TWILIO_SMS_FROM = process.env.TWILIO_SMS_FROM;
if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN) {
  try {
    const Twilio = require('twilio');
    twilioClient = Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    console.log('Twilio configured');
  } catch (e) {
    console.warn('Twilio not available:', e.message);
  }
}

function normalizeMobile(raw) {
  if (!raw) return '';
  return raw.replace(/[^0-9]/g, '').replace(/^0+/, '');
}

async function appendOutbox(entry) {
  try {
    const DATA_DIR = path.join(__dirname, 'data');
    const DB_FILE = path.join(DATA_DIR, 'db.json');
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const j = JSON.parse(raw);
    j.outbox = j.outbox || [];
    j.outbox.push(entry);
    fs.writeFileSync(DB_FILE, JSON.stringify(j, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to persist outbox', e.message);
  }
}

async function sendWhatsAppOrSms(mobile, message) {
  const toWhatsApp = 'whatsapp:+' + normalizeMobile(mobile);
  const toSms = '+' + normalizeMobile(mobile);
  if (twilioClient && TWILIO_WHATSAPP_FROM) {
    // send whatsapp
    try {
      await twilioClient.messages.create({ from: TWILIO_WHATSAPP_FROM, to: toWhatsApp, body: message });
      return { ok: true, via: 'whatsapp' };
    } catch (e) {
      console.warn('Twilio WhatsApp send failed', e.message);
    }
  }
  if (twilioClient && TWILIO_SMS_FROM) {
    try {
      await twilioClient.messages.create({ from: TWILIO_SMS_FROM, to: toSms, body: message });
      return { ok: true, via: 'sms' };
    } catch (e) {
      console.warn('Twilio SMS send failed', e.message);
    }
  }
  // fallback: persist to outbox
  await appendOutbox({ to: mobile, body: message, at: new Date().toISOString() });
  return { ok: true, via: 'outbox' };
}

const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/recycle_app';

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'client')));

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function computeEventHash(event) {
  const clone = Object.assign({}, event);
  const str = JSON.stringify({
    type: clone.type,
    actor: clone.actor,
    location: clone.location,
    timestamp: clone.timestamp,
    notes: clone.notes,
    prevHash: clone.prevHash || ''
  });
  return crypto.createHash('sha256').update(str).digest('hex');
}

// Mongoose schemas
const EventSchema = new mongoose.Schema({
  id: String,
  trnId: String,
  type: String,
  actor: String,
  location: String,
  notes: String,
  timestamp: Date,
  prevHash: String,
  hash: String
}, { _id: false });

const MaterialSchema = new mongoose.Schema({
  id: { type: String, index: true, unique: true },
  trnId: String,
  type: String,
  quantity: Number,
  quality: String,
  role: String,
  location: String,
  notes: String,
  price: Number,
  contact: String,
  lat: Number,
  lon: Number,
  events: [EventSchema],
  updatedAt: Date
});

const Material = mongoose.model('Material', MaterialSchema);

async function migrateFromJsonIfEmpty() {
  try {
    const count = await Material.countDocuments();
    if (count > 0) return;
  } catch (e) {
    // ignore
  }
  const DATA_DIR = path.join(__dirname, 'data');
  const DB_FILE = path.join(DATA_DIR, 'db.json');
  if (!fs.existsSync(DB_FILE)) return;
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const j = JSON.parse(raw);
    if (Array.isArray(j.materials) && j.materials.length) {
      const docs = j.materials.map(m => ({
        id: m.id || makeId(),
        trnId: m.trnId || ('trn_' + makeId()),
        type: m.type,
        quantity: m.quantity,
        quality: m.quality,
        role: m.role,
        location: m.location,
        notes: m.notes,
        price: m.price || null,
        contact: m.contact || '',
        lat: m.lat || null,
        lon: m.lon || null,
        events: (m.events || []).map(e => ({
          id: e.id || makeId(),
          trnId: e.trnId || null,
          type: e.type,
          actor: e.actor,
          location: e.location,
          notes: e.notes,
          timestamp: e.timestamp ? new Date(e.timestamp) : new Date(),
          prevHash: e.prevHash || '',
          hash: e.hash || computeEventHash(e)
        })),
        updatedAt: m.updatedAt ? new Date(m.updatedAt) : new Date()
      }));
      await Material.insertMany(docs);
      console.log('Migrated', docs.length, 'materials from data/db.json');
    }
  } catch (e) {
    console.error('Migration failed', e.message);
  }
}

// connect and start
mongoose.connect(MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(async () => {
    console.log('Connected to MongoDB', MONGO_URI);
    await migrateFromJsonIfEmpty();

    // API routes (use async handlers)
    app.get('/api/materials', async (req, res) => {
      const q = req.query.q || '';
      const role = req.query.role;
      const filter = {};
      if (role) filter.role = role;
      let items = await Material.find(filter).lean();
      if (q) {
        const qq = q.toLowerCase();
        items = items.filter(m => ((m.type||'') + ' ' + (m.location||'') + ' ' + (m.notes||'')).toLowerCase().includes(qq));
      }
      res.json(items);
    });

    app.post('/api/materials', async (req, res) => {
      const body = req.body || {};
      const trnId = body.trnId || ('trn_' + makeId());
      const contact = body.contact || '';
      const record = new Material({
        id: makeId(),
        trnId,
        type: body.type || 'Unknown',
        quantity: body.quantity || 0,
        quality: body.quality || 'C',
        role: body.role || 'generator',
        location: body.location || '',
        notes: body.notes || '',
        price: body.price || null,
        contact: contact,
        lat: typeof body.lat === 'number' ? body.lat : null,
        lon: typeof body.lon === 'number' ? body.lon : null,
        events: [],
        updatedAt: new Date()
      });
      const initEvent = {
        id: makeId(),
        trnId,
        type: 'registered',
        actor: contact || '',
        location: record.location || '',
        notes: body.notes || 'Initial registration',
        timestamp: new Date(),
        prevHash: ''
      };
      initEvent.hash = computeEventHash(initEvent);
      record.events.push(initEvent);
      await record.save();

      res.status(201).json(record.toObject());
    });

    // matches: reuse computeMatchScore logic by fetching all materials
    app.post('/api/matches', async (req, res) => {
      const body = req.body || {};
      const id = body.id;
      const maxResults = Number(body.maxResults) || 10;
      let source = null;
      if (id) source = await Material.findOne({ id }).lean();
      if (!source && body.type) {
        source = {
          id: 'query',
          type: body.type,
          quantity: body.quantity || 0,
          quality: body.quality || 'C',
          role: body.role || 'generator',
          location: body.location || '',
          price: body.price || null,
          lat: typeof body.lat === 'number' ? body.lat : null,
          lon: typeof body.lon === 'number' ? body.lon : null
        };
      }
      if (!source) return res.status(400).json({ error: 'Provide id of existing material or query criteria (type)' });
      const candidates = (await Material.find({}).lean()).filter(m => m.id !== source.id);
      const scored = candidates.map(c => ({ material: c, score: computeMatchScore(source, c) }))
        .filter(s => s.score !== -Infinity)
        .sort((a,b) => b.score - a.score)
        .slice(0, maxResults);
      res.json(scored);
    });

    // Ensure preflight is accepted and log incoming auth requests




    app.get('/api/provenance/:id', async (req, res) => {
      const id = req.params.id;
      const m = await Material.findOne({ id }).lean();
      if (!m) return res.status(404).json({ error: 'Material not found' });
      res.json(m.events || []);
    });

    // debug endpoint to read outbox (WhatsApp/SMS messages persisted when providers not configured)
    app.get('/api/outbox', async (req, res) => {
      try {
        const DATA_DIR = path.join(__dirname, 'data');
        const DB_FILE = path.join(DATA_DIR, 'db.json');
        const raw = fs.readFileSync(DB_FILE, 'utf8');
        const j = JSON.parse(raw);
        res.json(j.outbox || []);
      } catch (e) {
        res.json([]);
      }
    });

    app.post('/api/provenance/:id', async (req, res) => {
      const id = req.params.id;
      const body = req.body || {};
      const role = body.role || 'generator';
      const mat = await Material.findOne({ id });
      if (!mat) return res.status(404).json({ error: 'Material not found' });
      const trnId = body.trnId || ('trn_' + makeId());
      const related = Array.isArray(body.relatedMaterialIds) ? body.relatedMaterialIds : [];
      if (!related.includes(id)) related.unshift(id);

      const requestedType = (body.type || 'transfer');
      const allowedByRole = {
        generator: ['created'],
        recycler: ['created','verified','picked_up','in_transit','transaction']
      };
      if (!allowedByRole[role] || !allowedByRole[role].includes(requestedType)) {
        return res.status(403).json({ error: 'Your role (' + role + ') is not permitted to record event type: ' + requestedType });
      }

      const created = [];
      for (const mid of related) {
        const m2 = await Material.findOne({ id: mid });
        if (!m2) continue;
        const ev = {
          id: makeId(),
          trnId,
          type: requestedType,
          actor: body.actor || (body.contact || ''),
          role: role,
          location: body.location || m2.location || '',
          notes: body.notes || '',
          timestamp: new Date(),
          prevHash: (m2.events && m2.events.length) ? m2.events[m2.events.length-1].hash : ''
        };
        ev.hash = computeEventHash(ev);
        m2.events = m2.events || [];
        m2.events.push(ev);
        m2.updatedAt = new Date();
        await m2.save();
        created.push({ materialId: mid, event: ev });
      }
      if (!created.length) return res.status(400).json({ error: 'No material events created' });
      if (created.length === 1) return res.status(201).json(created[0].event);
      res.status(201).json({ trnId, created });
    });

    app.post('/api/transactions', async (req, res) => {
      const body = req.body || {};
      const materialIds = Array.isArray(body.materialIds) ? body.materialIds : [];
      if (!materialIds.length) return res.status(400).json({ error: 'Provide materialIds array' });
      const trnId = body.trnId || ('trn_' + makeId());
      const added = [];
      for (const id of materialIds) {
        const m = await Material.findOne({ id });
        if (!m) continue;
        const ev = {
          id: makeId(),
          trnId,
          type: body.type || 'transfer',
          actor: body.actor || '',
          location: body.location || m.location || '',
          notes: body.notes || '',
          timestamp: new Date(),
          prevHash: (m.events && m.events.length) ? m.events[m.events.length-1].hash : ''
        };
        ev.hash = computeEventHash(ev);
        m.events = m.events || [];
        m.events.push(ev);
        m.updatedAt = new Date();
        await m.save();
        added.push({ materialId: id, event: ev });
      }
      res.status(201).json({ trnId, added });
    });

    app.get('/api/transactions/:trnId', async (req, res) => {
      const trnId = req.params.trnId;
      const materials = await Material.find({ 'events.trnId': trnId }).lean();
      const events = [];
      materials.forEach(m => {
        (m.events || []).forEach(e => {
          if (e.trnId === trnId) events.push(Object.assign({ materialId: m.id, materialType: m.type }, e));
        });
      });
      if (!events.length) return res.status(404).json({ error: 'Transaction not found' });
      events.sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp));
      res.json(events);
    });

    app.put('/api/materials/:id', async (req, res) => {
      const id = req.params.id;
      const updated = await Material.findOneAndUpdate({ id }, Object.assign({}, req.body, { updatedAt: new Date() }), { new: true }).lean();
      if (!updated) return res.status(404).json({ error: 'Not found' });
      res.json(updated);
    });

    app.delete('/api/materials/:id', async (req, res) => {
      const id = req.params.id;
      const deleted = await Material.findOneAndDelete({ id }).lean();
      res.json({ deleted: deleted ? 1 : 0 });
    });

    app.listen(PORT, () => {
      console.log(`Recycle app server running on http://localhost:${PORT}`);
    });
  })
  .catch(err => {
    console.error('Failed to connect to MongoDB:', err.message);
    console.log('Falling back to file-based DB');
    registerFileRoutes(app);
    app.listen(PORT, () => {
      console.log(`Recycle app server running on http://localhost:${PORT} (file DB)`);
    });
  });
// Register file-backed (fallback) routes when MongoDB is not available
function registerFileRoutes(app) {
  const DATA_DIR = path.join(__dirname, 'data');
  const DB_FILE = path.join(DATA_DIR, 'db.json');

  function ensureDataDir() { if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true }); }

  function loadDB() {
    ensureDataDir();
    if (!fs.existsSync(DB_FILE)) {
      const seed = { materials: [] };
      fs.writeFileSync(DB_FILE, JSON.stringify(seed, null, 2));
      return seed;
    }
    try { const raw = fs.readFileSync(DB_FILE, 'utf8'); return JSON.parse(raw); } catch (e) { return { materials: [] }; }
  }

  function saveDB(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

  // init sample data if empty
  const db = loadDB();
  if (!db.materials || !db.materials.length) {
    db.materials = [
      { id: makeId(), type: 'Plastic - PET', quantity: 120, quality: 'A', role: 'generator', location: 'Nairobi, Kenya', notes: 'Clean bottles, sorted', updatedAt: new Date().toISOString() },
      { id: makeId(), type: 'Paper - Corrugated', quantity: 300, quality: 'B', role: 'recycler', location: 'Kisumu, Kenya', notes: 'Moisture present', updatedAt: new Date().toISOString() }
    ];
    saveDB(db);
  }

  app.use(express.static(path.join(__dirname, 'client')));

  // API routes (file-backed)
  app.get('/api/materials', (req, res) => {
    const q = req.query.q || '';
    const role = req.query.role;
    let results = loadDB().materials;
    if (q) {
      const qq = q.toLowerCase();
      results = results.filter(m => ((m.type || '') + ' ' + (m.location || '') + ' ' + (m.notes||'')).toLowerCase().includes(qq));
    }
    if (role) results = results.filter(m => m.role === role);
    res.json(results);
  });



  // outbox for messages
  app.get('/api/outbox', (req, res) => {
    try {
      const db = loadDB();
      res.json(db.outbox || []);
    } catch (e) { res.json([]); }
  });

  app.post('/api/contact', async (req, res) => {
    const body = req.body || {};
    const name = (body.name || '').trim();
    const email = (body.email || '').trim();
    const message = (body.message || '').trim();
    const trn = (body.trn || '').trim();
    if (!name || !email || !message) return res.status(400).json({ error: 'Missing name, email or message' });

    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      try {
        const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587, secure: (process.env.SMTP_SECURE === 'true') || false, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
        const mailOptions = { from: `"${name}" <${email}>`, to: process.env.CONTACT_TO || process.env.SMTP_USER, subject: `Contact from Recycle App: ${name}${trn ? ' — ' + trn : ''}`, text: `${message}\n\nTRN: ${trn || ''}\nFrom: ${name} <${email}>` };
        await transporter.sendMail(mailOptions);
        return res.json({ ok: true, method: 'email' });
      } catch (err) { console.error('Failed to send email:', err.message); }
    }

    const db = loadDB();
    db.contacts = db.contacts || [];
    db.contacts.push({ id: makeId(), name, email, message, trn: trn || null, createdAt: new Date().toISOString() });
    saveDB(db);
    res.status(201).json({ ok: true, method: 'saved' });
  });

  app.post('/api/materials', async (req, res) => {
    const body = req.body || {};
    const trnId = body.trnId || ('trn_' + makeId());
    const contact = body.contact || '';
    const record = { id: makeId(), trnId, type: body.type || 'Unknown', quantity: body.quantity || 0, quality: body.quality || 'C', role: body.role || 'generator', location: body.location || '', notes: body.notes || '', price: body.price || null, contact: contact, lat: typeof body.lat === 'number' ? body.lat : null, lon: typeof body.lon === 'number' ? body.lon : null, events: [], updatedAt: new Date().toISOString() };
    const initEvent = { id: makeId(), trnId, type: 'registered', actor: contact || '', location: record.location || '', notes: body.notes || 'Initial registration', timestamp: new Date().toISOString(), prevHash: '' };
    initEvent.hash = computeEventHash(initEvent);
    record.events.push(initEvent);
    const db = loadDB(); db.materials.unshift(record); saveDB(db);

    // send TRN via WhatsApp/SMS if contact provided
    if (contact) {
      const msg = `Your listing has been created. TRN: ${trnId}.\nType: ${record.type} · Qty: ${record.quantity}kg · Quality: ${record.quality} · Location: ${record.location}`;
      try {
        await sendWhatsAppOrSms(contact, msg);
      } catch (e) {
        console.warn('Failed to send TRN message', e.message);
      }
    }

    res.status(201).json(record);
  });

  // matching helpers (local copy)
  function haversineDistanceKM(lat1, lon1, lat2, lon2) { if ([lat1, lon1, lat2, lon2].some(v => v === null || v === undefined)) return null; const toRad = v => (v * Math.PI) / 180; const R = 6371; const dLat = toRad(lat2 - lat1); const dLon = toRad(lon2 - lon1); const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon/2) * Math.sin(dLon/2); const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)); return R * c; }
  function qualityScore(srcQ, tgtQ) { const order = { 'A': 3, 'B': 2, 'C': 1 }; const s = (order[tgtQ] || 0) - (order[srcQ] || 0); if (s === 0) return 20; if (Math.abs(s) === 1) return 10; return 0; }
  function computeMatchScore(source, candidate) { if (!source || !candidate) return -Infinity; if (source.role === candidate.role) return -Infinity; let score = 0; const srcType = (source.type || '').toLowerCase(); const tgtType = (candidate.type || '').toLowerCase(); if (!srcType || !tgtType) return -Infinity; if (srcType === tgtType) score += 40; else if (tgtType.includes(srcType) || srcType.includes(tgtType)) score += 15; score += qualityScore(source.quality, candidate.quality); if (source.lat !== null && source.lon !== null && candidate.lat !== null && candidate.lon !== null) { const d = haversineDistanceKM(source.lat, source.lon, candidate.lat, candidate.lon); const closeness = Math.max(0, 1 - Math.min(d, 200) / 200); score += Math.round(25 * closeness); } else { const locA = (source.location || '').toLowerCase(); const locB = (candidate.location || '').toLowerCase(); if (locA && locB && (locA === locB)) score += 15; else if (locA && locB && (locA.includes(locB) || locB.includes(locA))) score += 8; } if (source.role === 'generator' && source.price != null && candidate.price != null) { if (source.price <= candidate.price) score += 25; else { const diff = Math.min(1, (source.price - candidate.price) / Math.max(1, candidate.price)); score -= Math.round(20 * diff); } } else if (source.role === 'recycler' && source.price != null && candidate.price != null) { if (candidate.price <= source.price) score += 25; else { const diff = Math.min(1, (candidate.price - source.price) / Math.max(1, source.price)); score -= Math.round(20 * diff); } } return score; }

  app.post('/api/matches', (req, res) => { const body = req.body || {}; const id = body.id; const maxResults = Number(body.maxResults) || 10; const db = loadDB(); let source = null; if (id) source = db.materials.find(m => m.id === id); if (!source && body.type) { source = { id: 'query', type: body.type, quantity: body.quantity || 0, quality: body.quality || 'C', role: body.role || 'generator', location: body.location || '', price: body.price || null, lat: typeof body.lat === 'number' ? body.lat : null, lon: typeof body.lon === 'number' ? body.lon : null }; } if (!source) return res.status(400).json({ error: 'Provide id of existing material or query criteria (type)' }); const candidates = db.materials.filter(m => m.id !== source.id); const scored = candidates.map(c => ({ material: c, score: computeMatchScore(source, c) })).filter(s => s.score !== -Infinity).sort((a,b) => b.score - a.score).slice(0, maxResults); res.json(scored); });

  // Provenance endpoints (file-backed)
  app.get('/api/provenance/:id', (req, res) => { const id = req.params.id; const db = loadDB(); const m = db.materials.find(x => x.id === id); if (!m) return res.status(404).json({ error: 'Material not found' }); res.json(m.events || []); });

  app.post('/api/provenance/:id', (req, res) => {
    const id = req.params.id; const body = req.body || {}; const db = loadDB(); const idx = db.materials.findIndex(x => x.id === id); if (idx === -1) return res.status(404).json({ error: 'Material not found' }); const material = db.materials[idx]; const events = material.events = material.events || []; const trnId = body.trnId || ('trn_' + makeId()); const related = Array.isArray(body.relatedMaterialIds) ? body.relatedMaterialIds : []; if (!related.includes(id)) related.unshift(id); const created = []; related.forEach(mid => { const mi = db.materials.findIndex(x => x.id === mid); if (mi === -1) return; const mat = db.materials[mi]; const evs = mat.events = mat.events || []; const ev = { id: makeId(), trnId, type: body.type || 'transfer', actor: body.actor || '', location: body.location || mat.location || '', notes: body.notes || '', timestamp: new Date().toISOString(), prevHash: evs.length ? evs[evs.length-1].hash : '' }; ev.hash = computeEventHash(ev); evs.push(ev); mat.updatedAt = new Date().toISOString(); db.materials[mi] = mat; created.push({ materialId: mid, event: ev }); }); saveDB(db); if (!created.length) return res.status(400).json({ error: 'No material events created' }); if (created.length === 1) return res.status(201).json(created[0].event); res.status(201).json({ trnId, created }); });

  app.post('/api/transactions', (req, res) => { const body = req.body || {}; const materialIds = Array.isArray(body.materialIds) ? body.materialIds : []; if (!materialIds.length) return res.status(400).json({ error: 'Provide materialIds array' }); const trnId = body.trnId || ('trn_' + makeId()); const db = loadDB(); const added = []; materialIds.forEach(id => { const idx = db.materials.findIndex(x => x.id === id); if (idx === -1) return; const material = db.materials[idx]; const events = material.events = material.events || []; const ev = { id: makeId(), trnId, type: body.type || 'transfer', actor: body.actor || '', location: body.location || material.location || '', notes: body.notes || '', timestamp: new Date().toISOString(), prevHash: events.length ? events[events.length-1].hash : '' }; ev.hash = computeEventHash(ev); events.push(ev); material.updatedAt = new Date().toISOString(); db.materials[idx] = material; added.push({ materialId: id, event: ev }); }); saveDB(db); res.status(201).json({ trnId, added }); });

  app.get('/api/transactions/:trnId', (req, res) => { const trnId = req.params.trnId; const db = loadDB(); const events = []; db.materials.forEach(m => { (m.events || []).forEach(e => { if (e.trnId === trnId) events.push(Object.assign({ materialId: m.id, materialType: m.type }, e)); }); }); if (!events.length) return res.status(404).json({ error: 'Transaction not found' }); events.sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp)); res.json(events); });

  app.put('/api/materials/:id', (req, res) => { const id = req.params.id; const db = loadDB(); const idx = db.materials.findIndex(m => m.id === id); if (idx === -1) return res.status(404).json({ error: 'Not found' }); const updated = Object.assign(db.materials[idx], req.body, { updatedAt: new Date().toISOString() }); db.materials[idx] = updated; saveDB(db); res.json(updated); });

  app.delete('/api/materials/:id', (req, res) => { const id = req.params.id; const db = loadDB(); const before = db.materials.length; db.materials = db.materials.filter(m => m.id !== id); saveDB(db); res.json({ deleted: before - db.materials.length }); });}
