'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const Joi = require('joi');
const { query } = require('../config/db');
const { verifyToken, requireAuth, signToken } = require('../middleware/auth');

const router = express.Router();

// ─── Validation Schemas ───────────────────────────────────
const userRegisterSchema = Joi.object({
  name: Joi.string().min(2).max(100).trim().required(),
  email: Joi.string().email().lowercase().trim().required(),
  phone: Joi.string()
    .pattern(/^[+]?[0-9\s\-().]{7,20}$/)
    .required(),
  password: Joi.string().min(8).max(72).required(),
});

const userLoginSchema = Joi.object({
  email: Joi.string().email().lowercase().trim().required(),
  password: Joi.string().required(),
});

const authorityLoginSchema = Joi.object({
  email: Joi.string().email().lowercase().trim().required(),
  password: Joi.string().required(),
  authority_type: Joi.string().optional(),
});

// ─── POST /api/auth/user/register ─────────────────────────
router.post('/user/register', async (req, res) => {
  // Validate input
  const { error, value } = userRegisterSchema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { name, email, phone, password } = value;

  try {
    // Check for existing email
    const existing = await query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'An account with this email already exists.',
      });
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Insert user
    const result = await query(
      `INSERT INTO users (name, email, phone, password_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, phone, created_at`,
      [name, email, phone, passwordHash]
    );

    const user = result.rows[0];

    // Generate token
    const token = signToken({ id: user.id, type: 'user' });

    return res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    console.error('[Auth] User register error:', err.message);
    return res.status(500).json({ success: false, error: 'Registration failed. Please try again.' });
  }
});

// ─── POST /api/auth/user/login ────────────────────────────
router.post('/user/login', async (req, res) => {
  const { error, value } = userLoginSchema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { email, password } = value;

  try {
    const result = await query(
      'SELECT id, name, email, phone, password_hash, created_at FROM users WHERE email = $1',
      [email]
    );

    if (result.rows.length === 0) {
      // Generic message to prevent user enumeration
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    const token = signToken({ id: user.id, type: 'user' });

    return res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    console.error('[Auth] User login error:', err.message);
    return res.status(500).json({ success: false, error: 'Login failed. Please try again.' });
  }
});

// ─── POST /api/auth/authority/login ───────────────────────
router.post('/authority/login', async (req, res) => {
  const { error, value } = authorityLoginSchema.validate(req.body, { abortEarly: false });
  if (error) {
    return res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.details.map((d) => d.message),
    });
  }

  const { email, password } = value;

  try {
    const result = await query(
      `SELECT id, name, email, authority_type, jurisdiction, password_hash, is_active, created_at
       FROM authorities
       WHERE email = $1`,
      [email]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    const authority = result.rows[0];

    if (!authority.is_active) {
      return res.status(403).json({
        success: false,
        error: 'This authority account has been deactivated. Contact administration.',
      });
    }

    const valid = await bcrypt.compare(password, authority.password_hash);
    if (!valid) {
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    const token = signToken({
      id: authority.id,
      type: 'authority',
      authority_type: authority.authority_type,
    });

    return res.json({
      success: true,
      token,
      authority: {
        id: authority.id,
        name: authority.name,
        email: authority.email,
        authority_type: authority.authority_type,
        jurisdiction: authority.jurisdiction,
        created_at: authority.created_at,
      },
    });
  } catch (err) {
    console.error('[Auth] Authority login error:', err.message);
    return res.status(500).json({ success: false, error: 'Login failed. Please try again.' });
  }
});

// ─── GET /api/auth/me ─────────────────────────────────────
router.get('/me', verifyToken, requireAuth, async (req, res) => {
  try {
    if (req.user.type === 'user') {
      const result = await query(
        'SELECT id, name, email, phone, created_at FROM users WHERE id = $1',
        [req.user.id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'User not found.' });
      }
      return res.json({
        success: true,
        type: 'user',
        data: result.rows[0],
      });
    }

    if (req.user.type === 'authority') {
      const result = await query(
        `SELECT id, name, email, authority_type, jurisdiction, is_active, created_at
         FROM authorities WHERE id = $1`,
        [req.user.id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ success: false, error: 'Authority not found.' });
      }
      return res.json({
        success: true,
        type: 'authority',
        data: result.rows[0],
      });
    }

    return res.status(400).json({ success: false, error: 'Unknown account type.' });
  } catch (err) {
    console.error('[Auth] /me error:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to fetch profile.' });
  }
});

// ─── POST /api/auth/refresh ───────────────────────────────
router.post('/refresh', verifyToken, requireAuth, (req, res) => {
  try {
    // Issue a fresh token with the same payload
    const { id, type, authority_type } = req.user;
    const token = signToken({ id, type, ...(authority_type && { authority_type }) });

    return res.json({
      success: true,
      token,
      message: 'Token refreshed successfully.',
    });
  } catch (err) {
    console.error('[Auth] Token refresh error:', err.message);
    return res.status(500).json({ success: false, error: 'Token refresh failed.' });
  }
});

module.exports = router;
