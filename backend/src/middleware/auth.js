'use strict';

const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'fallback_dev_secret';

/**
 * Decode JWT from Authorization header and attach decoded payload to req.user.
 * Does NOT reject the request — call requireAuth to enforce authentication.
 */
function verifyToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    req.user = null;
    return next();
  }

  const token = authHeader.slice(7); // Remove "Bearer "
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded; // { id, type: 'user'|'authority', authority_type?, iat, exp }
    next();
  } catch (err) {
    req.user = null;
    next(); // Let requireAuth handle the rejection
  }
}

/**
 * Require a valid, decoded token on req.user.
 */
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please provide a valid Bearer token.',
    });
  }
  next();
}

/**
 * Require POLICE authority type.
 * Police have unrestricted access to the platform.
 */
function requirePolice(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }
  if (req.user.type !== 'authority' || req.user.authority_type !== 'POLICE') {
    return res.status(403).json({
      success: false,
      error: 'Access denied. Police authority required.',
    });
  }
  next();
}

/**
 * Require NGO or POLICE authority type.
 * Police can do everything an NGO can.
 */
function requireNGO(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }
  const allowed = ['NGO', 'POLICE'];
  if (req.user.type !== 'authority' || !allowed.includes(req.user.authority_type)) {
    return res.status(403).json({
      success: false,
      error: 'Access denied. NGO or Police authority required.',
    });
  }
  next();
}

/**
 * Require any authority account (POLICE, NGO, or other authority types).
 */
function requireAuthority(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }
  if (req.user.type !== 'authority') {
    return res.status(403).json({
      success: false,
      error: 'Access denied. Authority account required.',
    });
  }
  next();
}

/**
 * Require the X-Internal-Key header to match INTERNAL_API_KEY env var.
 * Used for internal microservice-to-service calls.
 */
function requireInternal(req, res, next) {
  const key = req.headers['x-internal-key'];
  if (!key || key !== process.env.INTERNAL_API_KEY) {
    return res.status(403).json({
      success: false,
      error: 'Forbidden. Invalid or missing internal API key.',
    });
  }
  next();
}

/**
 * Generate a signed JWT token.
 * @param {object} payload - { id, type, authority_type? }
 * @returns {string} JWT token
 */
function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}

module.exports = {
  verifyToken,
  requireAuth,
  requirePolice,
  requireNGO,
  requireAuthority,
  requireInternal,
  signToken,
};
