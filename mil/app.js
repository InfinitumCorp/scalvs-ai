// SPDX-License-Identifier: Apache-2.0
// Staff page for the MIL edition. The duty token is held in memory for the request only.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const notice = document.querySelector('#notice');
const statusEl = document.querySelector('#status');
const productsEl = document.querySelector('#products');
const productSelect = document.querySelector('#decide-product');
const note = (text) => { notice.textContent = text || ''; };

const remembered = {
  get(key) { try { return sessionStorage.getItem(key) || ''; } catch { return ''; } },
  set(key, value) { try { sessionStorage.setItem(key, value); } catch { /* private mode */ } },
};

document.querySelector('#commander-id').value = remembered.get('mil.commanderId');
document.querySelector('#commander-name').value = remembered.get('mil.commanderName');

async function api(path, options = {}) {
  const headers = { accept: 'application/json', ...(options.headers || {}) };
  if (options.body) headers['content-type'] = 'application/json';
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({ error: 'Unreadable response.' }));
  return { res, data };
}

function taskingFromForm() {
  const payload = { engine: document.querySelector('#engine').value };
  for (const [id, key] of [['#mission', 'mission'], ['#situation', 'situation'], ['#constraints', 'constraints'], ['#intent', 'commanderIntent']]) {
    const value = document.querySelector(id).value.trim();
    if (value) payload[key] = value;
  }
  const products = [...document.querySelectorAll('input[name="products"]:checked')].map((el) => el.value);
  if (products.length) payload.products = products;
  return payload;
}

function renderStatus(data) {
  if (!data?.enabled) {
    statusEl.textContent = data?.notice || 'The MIL edition is not enabled.';
    return;
  }
  const odin = data.odin?.configured ? `ODIN ${data.odin.host}` : 'ODIN not configured';
  statusEl.textContent = `${data.classification} · approval ${data.approval} · ${odin} · store ${data.persistence} · ${data.products} draft${data.products === 1 ? '' : 's'} · ${data.notice}`;
}

function renderProducts(products) {
  const previous = productSelect.value;
  productSelect.innerHTML = '';
  if (!products.length) {
    productsEl.innerHTML = '<p class="hint">No drafts yet.</p>';
    return;
  }
  productsEl.innerHTML = products.map((product) => {
    const sections = (product.sections || []).map((section) =>
      `<section class="body"><h4>${esc(section.heading)}</h4>${esc(section.body)}</section>`).join('');
    const courses = (product.courses || []).map((course) =>
      `<section class="body"><h4>${esc(course.name)}</h4>${esc(course.concept)}\nAdvantages: ${esc(course.advantages)}\nDisadvantages: ${esc(course.disadvantages)}\nRisk to force: ${esc(course.riskToForce)}\nRisk to mission: ${esc(course.riskToMission)}</section>`).join('');
    const noteText = product.commanderNote ? `<p class="meta">Commander note: ${esc(product.commanderNote)}</p>` : '';
    const actions = product.status === 'draft'
      ? `<button type="button" class="secondary" data-act="submit" data-id="${esc(product.id)}">Submit for commander approval</button>`
      : product.status === 'returned'
        ? `<button type="button" class="secondary" data-act="revise" data-id="${esc(product.id)}">Revise from the tasking form</button>`
        : '';
    return `<article data-id="${esc(product.id)}">
      <header><h3>${esc(product.title)}</h3><span class="status">${esc(product.status)} · rev ${esc(product.revision)}</span></header>
      <p class="banner">${esc(product.banner)}</p>
      <p class="meta">${esc(product.kind)} · ${esc(product.classification)} · ${esc(product.engine)}${product.odinRef ? ` · ODIN ${esc(product.odinRef)}` : ''}</p>
      ${sections}${courses}${noteText}
      <div class="card-actions">${actions}</div>
    </article>`;
  }).join('');
  for (const product of products) {
    if (product.kind === 'refusal') continue;
    const option = document.createElement('option');
    option.value = product.id;
    option.textContent = `${product.title} (${product.status})`;
    productSelect.append(option);
  }
  if (previous && [...productSelect.options].some((option) => option.value === previous)) productSelect.value = previous;
}

async function refresh() {
  const status = await api('/api/mil');
  renderStatus(status.data);
  if (!status.data.enabled) {
    renderProducts([]);
    return status.data;
  }
  const list = await api('/api/mil/products');
  renderProducts(list.data.products || []);
  return status.data;
}

document.querySelector('#tasking-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const payload = taskingFromForm();
  if (!payload.mission || payload.mission.length < 8) { note('Write a mission of at least 8 characters.'); return; }
  if (!payload.products?.length) { note('Choose at least one product.'); return; }
  const button = document.querySelector('#generate');
  button.disabled = true;
  try {
    const { data } = await api('/api/mil/drafts', { method: 'POST', body: JSON.stringify(payload) });
    if (data.refused) note(data.reason || 'Tasking refused.');
    else if (data.error) note(data.error);
    else note('Drafts are ready for commander approval. They are not orders.');
    await refresh();
  } catch {
    note('The MIL service could not be reached.');
  } finally {
    button.disabled = false;
  }
});

productsEl.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-act]');
  if (!button) return;
  const id = button.dataset.id;
  button.disabled = true;
  try {
    if (button.dataset.act === 'submit') {
      const { data } = await api(`/api/mil/products/${encodeURIComponent(id)}/submit`, { method: 'POST', body: '{}' });
      note(data.error || 'Submitted for commander approval.');
    } else {
      const { data } = await api(`/api/mil/products/${encodeURIComponent(id)}/revise`, {
        method: 'POST', body: JSON.stringify(taskingFromForm()),
      });
      note(data.error || 'Revision is a new draft. Submit it again for commander approval.');
    }
    await refresh();
  } catch {
    note('The MIL service could not be reached.');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#decide-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = productSelect.value;
  const commanderId = document.querySelector('#commander-id').value.trim();
  const name = document.querySelector('#commander-name').value.trim();
  const token = document.querySelector('#duty-token').value;
  remembered.set('mil.commanderId', commanderId);
  remembered.set('mil.commanderName', name);
  if (!id) { note('There is no draft to decide.'); return; }
  const { data } = await api(`/api/mil/products/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify({
      commander: { id: commanderId, name, role: 'commander' },
      decision: document.querySelector('#decision').value,
      comment: document.querySelector('#decision-comment').value,
    }),
  });
  note(data.error || `Decision recorded: ${data.status}. The draft was not executed.`);
  await refresh();
});

document.querySelector('#release-odin').addEventListener('click', async () => {
  const id = productSelect.value;
  const token = document.querySelector('#duty-token').value;
  if (!id) { note('Choose a draft to release.'); return; }
  const { data } = await api('/api/mil/odin/submit', {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: JSON.stringify({ productIds: [id] }),
  });
  if (data.error) note(data.error);
  else if (data.already) note('Already released to ODIN. Nothing was sent again.');
  else note(`Released to ODIN as ${data.odinRef}. Still not an order.`);
  await refresh();
});

refresh().catch(() => note('The MIL service could not be reached.'));
