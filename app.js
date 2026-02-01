const $ = sel => document.querySelector(sel);
const listEl = $('#list');
const searchEl = $('#search');
const roleEl = $('#role');
const trnEl = $('#trn');
const trnSearchBtn = $('#trnSearch');
const trnResults = $('#trn-results');

async function fetchMaterials() {
  const q = encodeURIComponent(searchEl.value || '');
  const role = encodeURIComponent(roleEl.value || '');
  const res = await fetch(`/api/materials?q=${q}&role=${role}`);
  return res.json();
}

function render(items) {
  if (!items || !items.length) {
    listEl.innerHTML = '<div class="empty">No listings found.</div>';
    return;
  }

  listEl.innerHTML = '';
  // display up to 10 items and alternate roles for visual variety
  const display = items.slice(0, 10);
  display.forEach((m, idx) => {
    const displayRole = (idx % 2 === 0) ? 'generator' : 'recycler';
    const priceTag = m.price ? ('₹' + m.price) : '';
    const trn = m.trnId || m.trn || '';
    const card = document.createElement('article');
    card.className = 'card';
    // compute current status from events
    const STATUS_STEPS = [
      { key: 'created', label: 'Listed' },
      { key: 'verified', label: 'Verified' },
      { key: 'picked_up', label: 'Picked Up' },
      { key: 'in_transit', label: 'In Transit' },
      { key: 'transaction', label: 'Completed' }
    ];
    const events = m.events || [];
    let currentStatus = 'created';
    for (let i = STATUS_STEPS.length - 1; i >= 0; i--) {
      if (events.find(e => e.type === STATUS_STEPS[i].key)) { currentStatus = STATUS_STEPS[i].key; break; }
    }

    card.innerHTML = `
      <div class="card-head">
        <strong>${m.type}</strong>
        <span class="role ${displayRole}">${displayRole}</span>
        <span class="status-badge" style="margin-left:8px; padding:4px 8px; border-radius:12px; background:#f1f5f9; font-size:0.85em;">${STATUS_STEPS.find(s=>s.key===currentStatus).label}</span>
      </div>
      <div class="meta">Qty: ${m.quantity} · Quality: ${m.quality || 'N/A'} · ${m.location}</div>
      ${trn ? `<div class="trn">TRN: <code class="trn-code">${trn}</code></div>` : ''}
      <div style="margin-top:8px; font-size:0.9em;">
        <label style="font-size:0.85em; color:#555;">Change Status:</label>
        <select class="status-select" data-id="${m.id}" style="margin-left:8px;">
          ${STATUS_STEPS.map(s => `<option value="${s.key}" ${s.key===currentStatus? 'selected':''}>${s.label}</option>`).join('')}
        </select>
      </div>
      <div class="notes">${m.notes || ''}</div>
      <div class="card-actions">
        <div class="actions-row">
          <button class="trace-btn" data-trn="${trn}" data-id="${m.id}">Trace</button>
          <button class="pricing-btn" data-trn="${trn}" data-id="${m.id}">View Pricing</button>
        </div>
        <div class="actions-row">
          <button class="status-btn" data-id="${m.id}" data-trn="${trn}">Check Status</button>
          <button class="contact-seller-btn" data-id="${m.id}" data-contact="${m.contact || ''}" data-trn="${trn}">Contact Seller</button>
        </div>
      </div>
      <div class="card-foot">${priceTag}</div>
    `;
    listEl.appendChild(card);
  });
}

async function refresh() {
  const items = await fetchMaterials();
  render(items);
}

async function changeStatusServer(id, status) {
  try {
    const auth = JSON.parse(sessionStorage.getItem('auth') || 'null');
    const role = auth ? auth.role : null;
    const allowedByRole = { generator: ['created'], recycler: ['created','verified','picked_up','in_transit','transaction'] };
    if (!auth || !role || !allowedByRole[role] || !allowedByRole[role].includes(status)) {
      alert('Your role is not permitted to set this status.');
      // refresh to revert UI
      await refresh();
      return;
    }
    const actor = auth ? auth.mobile : '';
    const headers = { 'Content-Type': 'application/json' };
    if (auth && auth.token) headers['x-auth-token'] = auth.token;
    const payload = { type: status, actor, notes: 'Updated via UI' };
    const res = await fetch(`/api/provenance/${encodeURIComponent(id)}`, { method: 'POST', headers, body: JSON.stringify(payload) });
    if (res.status === 201) {
      await refresh();
      alert('Status updated');
    } else {
      const j = await res.json().catch(() => ({}));
      alert('Failed to update status: ' + (j.error || res.statusText));
      await refresh();
    }
  } catch (e) {
    alert('Network error updating status');
  }
}

// delegate change events for status selects
listEl.addEventListener('change', (ev) => {
  if (!ev.target) return;
  if (ev.target.matches && ev.target.matches('.status-select')) {
    const id = ev.target.getAttribute('data-id');
    const value = ev.target.value;
    changeStatusServer(id, value);
  }
});

searchEl.addEventListener('input', () => {
  // debounce small
  clearTimeout(window._srch);
  window._srch = setTimeout(refresh, 250);
});
roleEl.addEventListener('change', refresh);

$('#add').addEventListener('click', async () => {
  const auth = JSON.parse(sessionStorage.getItem('auth') || 'null');
  
  // Form Validations
  const type = $('#type').value.trim();
  const quantity = Number($('#quantity').value);
  const quality = $('#quality').value.trim();
  const role = $('#roleSelect').value;
  const location = $('#location').value.trim();
  const contact = auth ? auth.mobile : $('#contact').value.trim();
  const price = Number($('#price').value);
  
  // Validate required fields
  if (!type) {
    alert('Please enter Material type (required)');
    return;
  }
  if (!quantity || quantity <= 0) {
    alert('Quantity must be a positive number (required)');
    return;
  }
  if (quantity > 100000) {
    alert('Quantity cannot exceed 100,000 kg');
    return;
  }
  if (!quality || !['A', 'B', 'C'].includes(quality.toUpperCase())) {
    alert('Quality must be A, B, or C (required)');
    return;
  }
  if (!location) {
    alert('Please enter Location (required)');
    return;
  }
  if (!contact) {
    alert('Please enter Contact information (required)');
    return;
  }
  // Validate contact format (mobile: 10 digits or email)
  const isValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
  const isValidMobile = /^[0-9]{10}$/.test(contact);
  if (!isValidEmail && !isValidMobile) {
    alert('Contact must be a valid email or 10-digit mobile number');
    return;
  }
  if (!price || price <= 0) {
    alert('Price must be a positive number (required)');
    return;
  }
  if (price > 100000) {
    alert('Price cannot exceed ₹100,000 per unit');
    return;
  }
  
  const payload = {
    type,
    quantity,
    quality: quality.toUpperCase(),
    role,
    location,
    notes: $('#notes').value.trim(),
    contact
  };
  const headers = { 'Content-Type': 'application/json' };
  if (auth && auth.token) headers['x-auth-token'] = auth.token;
  const res = await fetch('/api/materials', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  if (res.status === 201) {
    const created = await res.json().catch(()=>null);
    
    // Add listing to the visual list
    const addedListingsSection = $('#addedListingsSection');
    const addedListingsList = $('#addedListingsList');
    const addedListingsTableBody = $('#addedListingsTableBody');
    
    if (addedListingsSection && addedListingsList) {
      // Show the section if hidden
      addedListingsSection.style.display = 'block';
      
      // Create card element for added listing
      const card = document.createElement('article');
      card.className = 'card';
      const priceTag = price ? ('₹' + price + '/kg') : '';
      const priceTypeLabel = $('#priceType').value === 'fixed' ? '🔒 Fixed Price' : '🤝 Negotiable';
      const trnId = created && created.trnId ? created.trnId : 'N/A';
      
      card.innerHTML = `
        <div class="card-head">
          <strong>${payload.type}</strong>
          <span class="role ${payload.role}">${payload.role}</span>
          <span class="status-badge" style="margin-left:8px; padding:4px 8px; border-radius:12px; background:#dcfce7; color:#166534; font-size:0.85em;">✓ Created</span>
        </div>
        <div class="meta">Qty: ${payload.quantity} kg · Quality: ${payload.quality} · 📍 ${payload.location}</div>
        <div style="margin-top:8px; font-size:0.9em; color:#6b7280;">
          <div>📞 Contact: <strong>${payload.contact}</strong></div>
          <div>💰 ${priceTypeLabel}: <strong>${priceTag}</strong></div>
        </div>
        ${trnId !== 'N/A' ? `<div class="trn" style="margin-top:8px;">📋 TRN: <code class="trn-code">${trnId}</code></div>` : ''}
        ${payload.notes ? `<div class="notes" style="margin-top:8px; background:#f9fafb; padding:8px; border-radius:6px;">📝 ${payload.notes}</div>` : ''}
        <div class="card-foot" style="margin-top:12px; font-size:0.85em; color:#10b981; font-weight:600;">✓ Successfully Listed</div>
      `;
      
      addedListingsList.appendChild(card);
      
      // Add row to table view
      if (addedListingsTableBody) {
        const row = document.createElement('tr');
        row.style.borderBottom = '1px solid #f3f4f6';
        row.innerHTML = `
          <td style="padding:12px 14px; color:#1f2937; font-weight:500;">${payload.type}</td>
          <td style="padding:12px 14px; text-align:center; color:#6b7280;">${payload.quantity}</td>
          <td style="padding:12px 14px; text-align:center;">
            <span style="background:#dbeafe; color:#1e40af; padding:4px 8px; border-radius:4px; font-size:0.85em; font-weight:600;">${payload.quality}</span>
          </td>
          <td style="padding:12px 14px; color:#6b7280;">${payload.location}</td>
          <td style="padding:12px 14px; text-align:center;">
            <span class="role ${payload.role}" style="padding:4px 8px; border-radius:12px; font-size:0.8em; color:white; font-weight:600;">${payload.role}</span>
          </td>
          <td style="padding:12px 14px; text-align:center; color:#1f2937; font-weight:600;">₹${price}</td>
          <td style="padding:12px 14px; text-align:center;">
            <code style="background:#f3f4f6; padding:4px 8px; border-radius:4px; font-size:0.8em; color:#374151;">${trnId}</code>
          </td>
          <td style="padding:12px 14px; text-align:center;">
            <button onclick="this.parentElement.parentElement.remove();" style="background:#ef4444; color:white; padding:4px 8px; border:none; border-radius:4px; cursor:pointer; font-size:0.8em;">Delete</button>
          </td>
        `;
        addedListingsTableBody.appendChild(row);
      }
    }
    
    // Clear form and show success message
    $('#type').value = '';
    $('#quantity').value = '';
    $('#quality').value = '';
    $('#location').value = '';
    $('#notes').value = '';
    $('#price').value = '';
    $('#priceType').value = 'fixed';
    $('#roleSelect').value = '';
    
    // Hide the form and scroll to listings
    document.getElementById('listingForm').style.display = 'none';
    
    // Show success notification
    showSuccessNotification(payload.type, trnId);
    
    refresh();
  } else {
    alert('Failed to add listing');
  }
});

// Success notification function
function showSuccessNotification(materialType, trnId) {
  const notification = document.createElement('div');
  notification.style.cssText = `
    position:fixed;
    top:20px;
    right:20px;
    background:linear-gradient(135deg,#10b981,#059669);
    color:white;
    padding:20px 24px;
    border-radius:12px;
    box-shadow:0 10px 30px rgba(16,185,129,0.3);
    z-index:9999;
    animation:slideIn 0.3s ease;
    font-weight:600;
    max-width:400px;
  `;
  
  notification.innerHTML = `
    <div style="display:flex; align-items:center; gap:12px;">
      <span style="font-size:1.5em;">✓</span>
      <div>
        <div style="font-weight:700; font-size:1.05em;">Listing Created Successfully!</div>
        <div style="font-size:0.9em; margin-top:6px; opacity:0.95;">${materialType} added to marketplace</div>
        ${trnId !== 'N/A' ? `<div style="font-size:0.8em; margin-top:8px; background:rgba(255,255,255,0.2); padding:6px 8px; border-radius:4px; font-family:monospace;">TRN: ${trnId}</div>` : ''}
      </div>
    </div>
  `;
  
  document.body.appendChild(notification);
  
  // Auto remove after 4 seconds
  setTimeout(() => {
    notification.style.animation = 'slideOut 0.3s ease';
    setTimeout(() => notification.remove(), 300);
  }, 4000);
  
  // Scroll to added listings section
  const addedSection = document.getElementById('addedListingsSection');
  if (addedSection) {
    setTimeout(() => {
      addedSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 300);
  }
}

// Add CSS animations
if (!document.getElementById('notification-animations')) {
  const style = document.createElement('style');
  style.id = 'notification-animations';
  style.textContent = `
    @keyframes slideIn {
      from {
        transform: translateX(400px);
        opacity: 0;
      }
      to {
        transform: translateX(0);
        opacity: 1;
      }
    }
    @keyframes slideOut {
      from {
        transform: translateX(0);
        opacity: 1;
      }
      to {
        transform: translateX(400px);
        opacity: 0;
      }
    }
  `;
  document.head.appendChild(style);
}

// initial load
refresh();

// event delegation for matches
listEl.addEventListener('click', async (ev) => {
  const matchBtn = ev.target.closest && ev.target.closest('.match');
  const provBtn = ev.target.closest && ev.target.closest('.prov');
  // contact seller handling
  const contactBtn = ev.target.closest && ev.target.closest('.contact-seller-btn');
  if (contactBtn) {
    const contact = contactBtn.getAttribute('data-contact') || '';
    const trn = contactBtn.getAttribute('data-trn') || '';
    sessionStorage.setItem('contactPrefill', JSON.stringify({ to: contact, message: trn ? `I am interested in TRN: ${trn}` : '' , trn }));
    location.hash = 'contact';
    return;
  }

  // status button handling
  const statusBtn = ev.target.closest && ev.target.closest('.status');
  if (statusBtn) {
    const id = statusBtn.getAttribute('data-id');
    statusBtn.disabled = true;
    statusBtn.textContent = 'Loading...';
    try {
      const res = await fetch(`/api/provenance/${encodeURIComponent(id)}`);
      const events = await res.json();
      const content = document.getElementById('statusContent');
      content.innerHTML = '';
      const steps = [
        { key: 'created', label: 'Listed' },
        { key: 'verified', label: 'Verified' },
        { key: 'picked_up', label: 'Picked Up' },
        { key: 'in_transit', label: 'In Transit' },
        { key: 'transaction', label: 'Completed' }
      ];
      const eventsMap = {};
      events.forEach(e => { eventsMap[e.type] = e; });
      const timeline = document.createElement('div'); timeline.className = 'status-timeline';
      steps.forEach(s => {
        const div = document.createElement('div');
        div.className = 'status-step' + (eventsMap[s.key] ? ' completed' : '');
        const dot = document.createElement('div'); dot.className = 'dot'; dot.textContent = eventsMap[s.key] ? '✓' : '';
        const meta = document.createElement('div'); meta.className = 'meta'; meta.innerHTML = `<strong>${s.label}</strong>` + (eventsMap[s.key] ? ` - ${eventsMap[s.key].actor || eventsMap[s.key].actor || ''}` : ' - Pending');
        const time = document.createElement('div'); time.className = 'time'; time.textContent = eventsMap[s.key] ? new Date(eventsMap[s.key].timestamp || eventsMap[s.key].at).toLocaleString() : '';
        div.appendChild(dot);
        const wrap = document.createElement('div'); wrap.style.display = 'flex'; wrap.style.flexDirection = 'column'; wrap.appendChild(meta); wrap.appendChild(time);
        div.appendChild(wrap);
        timeline.appendChild(div);
      });
      content.appendChild(timeline);
      // full history
      const hlist = document.createElement('div'); hlist.style.marginTop = '12px'; hlist.innerHTML = '<h4 style="margin:6px 0;">Full History</h4>';
      events.slice().reverse().forEach(h => {
        const p = document.createElement('div'); p.style.fontSize = '0.9em'; p.style.color = '#444'; p.style.padding = '6px 0'; p.innerHTML = `<strong>${h.type}</strong> - ${h.actor || ''} @ ${new Date(h.timestamp || h.at).toLocaleString()}${h.notes ? ' - ' + h.notes : ''}`;
        hlist.appendChild(p);
      });
      content.appendChild(hlist);
      document.getElementById('statusModal').style.display = 'block';
      document.getElementById('statusOverlay').style.display = 'block';
    } catch (err) {
      alert('Error retrieving status');
    }
    statusBtn.disabled = false;
    statusBtn.textContent = 'Check Status';
    return;
  }
});

// TRN search handler
trnSearchBtn.addEventListener('click', async () => {
  const trn = (trnEl.value || '').trim();
  if (!trn) {
    trnResults.innerHTML = '<div class="empty">Enter a TRN id to search.</div>';
    return;
  }
  trnSearchBtn.disabled = true;
  trnSearchBtn.textContent = 'Searching...';
  try {
    const res = await fetch(`/api/transactions/${encodeURIComponent(trn)}`);
    if (res.status === 404) {
      trnResults.innerHTML = '<div class="empty">Transaction not found.</div>';
    } else {
      const events = await res.json();
      trnResults.innerHTML = `
        <h3>Transaction ${trn}</h3>
        ${events.map(e => `
          <div class="trn-item">
            <div><strong>${e.type}</strong> · ${e.actor || ''} · ${new Date(e.timestamp).toLocaleString()}</div>
            <div>Material: ${e.materialType} · ID: ${e.materialId}</div>
            <div class="prov-notes">${e.notes || ''}</div>
            <div class="prov-hash">${e.hash}</div>
          </div>
        `).join('')}
      `;
    }
  } catch (err) {
    trnResults.innerHTML = '<div class="empty">Error retrieving transaction.</div>';
  }
  trnSearchBtn.disabled = false;
  trnSearchBtn.textContent = 'Find TRN';
});

// Toggle between card and table view for added listings
function toggleListingView(viewType) {
  const cardViewContainer = document.getElementById('cardViewContainer');
  const tableViewContainer = document.getElementById('tableViewContainer');
  const cardViewBtn = document.getElementById('cardViewBtn');
  const tableViewBtn = document.getElementById('tableViewBtn');
  
  if (viewType === 'card') {
    cardViewContainer.style.display = 'block';
    tableViewContainer.style.display = 'none';
    cardViewBtn.style.background = '#7c3aed';
    cardViewBtn.style.color = 'white';
    tableViewBtn.style.background = '#e5e7eb';
    tableViewBtn.style.color = '#374151';
  } else if (viewType === 'table') {
    cardViewContainer.style.display = 'none';
    tableViewContainer.style.display = 'block';
    cardViewBtn.style.background = '#e5e7eb';
    cardViewBtn.style.color = '#374151';
    tableViewBtn.style.background = '#7c3aed';
    tableViewBtn.style.color = 'white';
  }
}
