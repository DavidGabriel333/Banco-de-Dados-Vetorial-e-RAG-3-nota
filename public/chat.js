(() => {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
  const hist = [];
  const wrap = document.createElement('div');
  wrap.innerHTML = `<button id="chatBtn">🤖 Assistente</button><div id="chatPanel" hidden><div class="chead">🤖 Assistente GameVault <span id="chatX">✕</span></div>
    <div id="msgs"></div><div class="cin"><input id="chatQ" placeholder="Pergunte sobre jogos, preços, entrega..."><button id="chatGo">➤</button></div></div>`;
  document.body.appendChild(wrap);
  const $ = (s) => document.querySelector(s);
  const add = (cls, html) => { const d = document.createElement('div'); d.className = 'm ' + cls; d.innerHTML = html; $('#msgs').appendChild(d); $('#msgs').scrollTop = 1e9; return d; };
  add('b', `Olá! Sou o assistente da GameVault 🎮 Pergunte sobre jogos, plataformas, preços ou como comprar.<div class="sug">
    <button data-q="Quais jogos de corrida vocês têm?">🏎️ Jogos de corrida</button><button data-q="Quero um RPG para PC de até 200 reais">🗡️ RPG até R$ 200</button><button data-q="Como funciona a entrega?">📦 Entrega</button></div>`);
  async function enviar(q) {
    q = (q || $('#chatQ').value).trim(); if (!q) return; $('#chatQ').value = '';
    add('u', esc(q)); const m = add('b', 'Buscando no banco vetorial e gerando a resposta…');
    try {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pergunta: q, historico: hist.slice(-6) }) });
      const d = await r.json();
      if (!r.ok) { m.textContent = d.erro; return; }
      hist.push({ role: 'user', text: q }, { role: 'model', text: d.resposta });
      m.innerHTML = fmt(d.resposta) + `<details><summary>🔎 ${d.fontes.length} trechos recuperados do banco vetorial</summary>` + d.fontes.map((f) =>
        `<div class="src">${f.tipo === 'jogo' ? '🎮' : '📄'} <b>${esc(f.titulo || '')}</b> · ${(f.similaridade * 100).toFixed(0)}%${f.tipo === 'jogo' && f.ref_id ? `<button data-id="${esc(f.ref_id)}">Ver jogo</button>` : ''}</div>`).join('') + '</details>';
    } catch { m.textContent = 'Não consegui falar com o servidor.'; }
    $('#msgs').scrollTop = 1e9;
  }
  $('#chatBtn').onclick = () => { $('#chatPanel').hidden = false; $('#chatBtn').hidden = true; $('#chatQ').focus(); };
  $('#chatX').onclick = () => { $('#chatPanel').hidden = true; $('#chatBtn').hidden = false; };
  $('#chatGo').onclick = () => enviar();
  $('#chatQ').onkeydown = (e) => { if (e.key === 'Enter') enviar(); };
  $('#msgs').onclick = (e) => { if (e.target.dataset.q) enviar(e.target.dataset.q); };
})();
