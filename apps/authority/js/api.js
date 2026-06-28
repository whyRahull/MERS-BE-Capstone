/**
 * CareVault Authority Dashboard - Shared API Utilities
 * Base URL, auth helpers, formatters, toast system
 */

const BASE_URL = (() => {
  if (window.location.protocol === 'file:') return 'http://localhost:3001';
  if (window.location.port === '8080' || window.location.port === '8081') {
    return `${window.location.protocol}//${window.location.hostname}:3001`;
  }
  return '';
})();

const HANDSOS_URL = (() => {
  if (window.location.protocol === 'file:') return 'http://localhost:5002';
  if (window.location.port === '8080' || window.location.port === '8081' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
    return `${window.location.protocol}//${window.location.hostname}:5002`;
  }
  return '/handsos';
})();
const TOKEN_KEY = 'cv_authority_token';
const USER_KEY = 'cv_authority';

/** Core API helper with Authorization header */
async function api(method, path, body = null, baseUrl = BASE_URL) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const opts = { method, headers };
  if (body && method !== 'GET') opts.body = JSON.stringify(body);

  try {
    const res = await fetch(`${baseUrl}${path}`, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw { status: res.status, message: data.message || data.error || 'Request failed' };
    return data;
  } catch (err) {
    if (err.status === 401) { logout(); return; }
    throw err;
  }
}

/** HandSOS service API call */
async function handSOSApi(method, path, body = null) {
  return api(method, path, body, HANDSOS_URL);
}

/** Logout: clear storage, redirect */
function logout() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  window.location.href = 'index.html';
}

/** Get current user info */
function getCurrentUser() {
  try { return JSON.parse(localStorage.getItem(USER_KEY)) || null; }
  catch { return null; }
}

/**
 * Check auth on page load - redirect if not authenticated
 * @param {string|null} requiredType - 'police' | 'ngo' | null
 */
function checkAuth(requiredType = null) {
  const token = localStorage.getItem(TOKEN_KEY);
  const user = getCurrentUser();
  if (!token || !user) { window.location.href = 'index.html'; return null; }
  
  const userType = (user.authority_type || '').toLowerCase();
  const reqType = (requiredType || '').toLowerCase();
  
  if (requiredType && userType !== reqType) {
    if (userType === 'police') window.location.href = 'police.html';
    else if (userType === 'ngo') window.location.href = 'ngo.html';
    else logout();
    return null;
  }
  return user;
}

/** Format ISO date string */
function formatDate(iso, includeTime = true) {
  if (!iso) return 'N/A';
  const d = new Date(iso);
  const opts = { year: 'numeric', month: 'short', day: 'numeric' };
  if (includeTime) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
  return d.toLocaleString('en-IN', opts);
}

/** Relative time (e.g. "2 hours ago") */
function timeAgo(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/** Severity badge HTML */
function formatSeverity(level) {
  const map = {
    high: { cls: 'badge-high', label: '🔴 High' },
    medium: { cls: 'badge-medium', label: '🟡 Medium' },
    low: { cls: 'badge-low', label: '🟢 Low' },
  };
  const s = (level || '').toLowerCase();
  const entry = map[s] || { cls: 'badge-medium', label: level || 'Unknown' };
  return `<span class="badge ${entry.cls}">${entry.label}</span>`;
}

/** Status badge HTML */
function formatStatus(status) {
  const map = {
    pending: { cls: 'badge-pending', label: '⏳ Pending' },
    reviewing: { cls: 'badge-reviewing', label: '🔍 Reviewing' },
    approved: { cls: 'badge-approved', label: '✅ Approved' },
    dispatched: { cls: 'badge-dispatched', label: '🚔 Dispatched' },
    resolved: { cls: 'badge-resolved', label: '✔ Resolved' },
    active: { cls: 'badge-active', label: '🟢 Active' },
    inactive: { cls: 'badge-inactive', label: '⚫ Inactive' },
    assigned: { cls: 'badge-reviewing', label: '📋 Assigned' },
    closed: { cls: 'badge-resolved', label: '🔒 Closed' },
  };
  const s = (status || '').toLowerCase();
  const entry = map[s] || { cls: 'badge-ghost', label: status || 'Unknown' };
  return `<span class="badge ${entry.cls}">${entry.label}</span>`;
}

/**
 * Show toast notification
 * @param {string} title
 * @param {string} message
 * @param {'success'|'error'|'warning'|'info'} type
 * @param {number} duration
 */
function showToast(title, message = '', type = 'info', duration = 4000) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || 'ℹ️'}</span>
    <div class="toast-content">
      <div class="toast-title">${title}</div>
      ${message ? `<div class="toast-message">${message}</div>` : ''}
    </div>
    <button class="btn-icon" onclick="this.parentElement.remove()" style="margin-left:auto;">✕</button>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

/** Animated counter */
function animateCounter(el, target, duration = 1000) {
  if (!el) return;
  const start = parseInt(el.textContent) || 0;
  const range = target - start;
  const startTime = performance.now();
  function update(currentTime) {
    const elapsed = currentTime - startTime;
    const progress = Math.min(elapsed / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    el.textContent = Math.round(start + range * eased);
    if (progress < 1) requestAnimationFrame(update);
  }
  requestAnimationFrame(update);
}

/** Truncate string */
function truncate(str, max = 40) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max) + '…' : str;
}

/** Debounce */
function debounce(fn, delay = 300) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); };
}

/** Build query string from object */
function buildQuery(params) {
  const q = Object.entries(params)
    .filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return q ? `?${q}` : '';
}
