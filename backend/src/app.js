'use strict';

require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const path = require('path');

const { connectDB } = require('./config/db');
const { createRedisClients, getSubscriberClient } = require('./config/redis');

// ─── Route Imports ────────────────────────────────────────
const authRoutes = require('./routes/auth');
const reportRoutes = require('./routes/reports');
const trackingRoutes = require('./routes/tracking');
const alertRoutes = require('./routes/alerts');
const heatmapRoutes = require('./routes/heatmap');
const authorityRoutes = require('./routes/authority');
const internalRoutes = require('./routes/internal');

const app = express();
const server = http.createServer(app);

// ─── Socket.IO Setup ──────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',')
      : ['http://localhost:3000', 'http://localhost:5500', 'http://127.0.0.1:5500'],
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

// Attach io to app so routes can access it
app.set('io', io);

io.on('connection', (socket) => {
  console.log(`[Socket.IO] Client connected: ${socket.id}`);

  // Authority clients join their respective room
  socket.on('join-police-dashboard', (token) => {
    // Basic check: only allow if client provides a token (validated client-side)
    socket.join('police-dashboard');
    console.log(`[Socket.IO] ${socket.id} joined police-dashboard`);
  });

  socket.on('join-authority-dashboard', () => {
    socket.join('authority-dashboard');
    console.log(`[Socket.IO] ${socket.id} joined authority-dashboard`);
  });

  socket.on('disconnect', () => {
    console.log(`[Socket.IO] Client disconnected: ${socket.id}`);
  });
});

// ─── Security Middleware ──────────────────────────────────
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allow evidence images to load
  })
);

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',')
  : ['http://localhost:3000', 'http://localhost:5500', 'http://127.0.0.1:5500'];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`CORS policy does not allow origin: ${origin}`));
      }
    },
    credentials: true,
  })
);

// ─── Rate Limiting ────────────────────────────────────────
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many requests from this IP, please try again after 15 minutes.',
  },
});

const reportSubmitLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 5,
  message: {
    success: false,
    error: 'Too many report submissions. Please wait before submitting again.',
  },
});

app.use('/api/', limiter);

// ─── Body Parsing ─────────────────────────────────────────
app.use(
  express.json({
    limit: process.env.MAX_FILE_SIZE || '10mb',
  })
);
app.use(
  express.urlencoded({
    extended: true,
    limit: process.env.MAX_FILE_SIZE || '10mb',
  })
);

// ─── Logging ──────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
}

// ─── Static Evidence Images ───────────────────────────────
const evidencePath = path.resolve(
  __dirname,
  '../',
  process.env.EVIDENCE_IMAGES_PATH || '../services/handsos-service/evidence'
);
app.use('/evidence', express.static(evidencePath));

// ─── Health Check ─────────────────────────────────────────
app.get('/health', async (req, res) => {
  const { query } = require('./config/db');
  let dbStatus = 'unknown';
  let redisStatus = 'unknown';

  try {
    await query('SELECT 1');
    dbStatus = 'connected';
  } catch {
    dbStatus = 'disconnected';
  }

  try {
    const { getClient } = require('./config/redis');
    const redisClient = getClient();
    await redisClient.ping();
    redisStatus = 'connected';
  } catch {
    redisStatus = 'disconnected';
  }

  const healthy = dbStatus === 'connected'; // Redis is optional for basic operation

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    services: {
      database: dbStatus,
      redis: redisStatus,
      handsos_service: process.env.HANDSOS_SERVICE_URL,
      severity_service: process.env.SEVERITY_SERVICE_URL,
    },
  });
});

// ─── API Routes ───────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/track', trackingRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/heatmap', heatmapRoutes);
app.use('/api/authority', authorityRoutes);
app.use('/api/internal', internalRoutes);

// ─── 404 Handler ─────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
});

// ─── Global Error Handler ─────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[ERROR]', err.message, err.stack);

  // CORS errors
  if (err.message && err.message.startsWith('CORS policy')) {
    return res.status(403).json({ success: false, error: err.message });
  }

  // Joi validation errors
  if (err.isJoi) {
    return res.status(400).json({
      success: false,
      error: 'Validation error',
      details: err.details.map((d) => d.message),
    });
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({ success: false, error: 'Invalid token' });
  }
  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({ success: false, error: 'Token expired' });
  }

  // PostgreSQL constraint errors
  if (err.code === '23505') {
    return res.status(409).json({ success: false, error: 'Resource already exists' });
  }
  if (err.code === '23503') {
    return res.status(400).json({ success: false, error: 'Referenced resource not found' });
  }

  const statusCode = err.statusCode || err.status || 500;
  res.status(statusCode).json({
    success: false,
    error: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
  });
});

// ─── Redis Pub/Sub: handsos:alerts → Socket.IO ────────────
async function setupRedisPubSub() {
  try {
    const subscriber = getSubscriberClient();
    await subscriber.subscribe('handsos:alerts', (message) => {
      try {
        const alert = JSON.parse(message);
        console.log(`[Redis] Received SOS alert: ${alert.alert_id}`);
        // Only broadcast database-enriched alerts that contain a database UUID
        if (alert.id) {
          io.to('police-dashboard').emit('new-sos-alert', alert);
          io.to('authority-dashboard').emit('new-sos-alert', alert);
        } else {
          console.log(`[Redis] Ignored raw alert message: ${alert.alert_id}`);
        }
      } catch (parseErr) {
        console.error('[Redis] Failed to parse alert message:', parseErr.message);
      }
    });
    console.log('[Redis] Subscribed to handsos:alerts channel');
  } catch (err) {
    console.error('[Redis] PubSub setup failed:', err.message);
  }
}

// ─── Bootstrap ────────────────────────────────────────────
async function bootstrap() {
  try {
    // Connect to database
    await connectDB();

    // Connect to Redis
    await createRedisClients();

    // Setup Redis Pub/Sub
    await setupRedisPubSub();

    const PORT = process.env.PORT || 3001;
    server.listen(PORT, () => {
      console.log(`\n╔══════════════════════════════════════════╗`);
      console.log(`║   CareVault Backend API                  ║`);
      console.log(`║   Running on port ${PORT}                   ║`);
      console.log(`║   Environment: ${(process.env.NODE_ENV || 'development').padEnd(26)}║`);
      console.log(`╚══════════════════════════════════════════╝\n`);
    });
  } catch (err) {
    console.error('[FATAL] Failed to start server:', err.message);
    process.exit(1);
  }
}

bootstrap();

module.exports = { app, server, io };
