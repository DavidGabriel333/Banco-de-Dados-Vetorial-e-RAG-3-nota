// Banco vetorial (Supabase pgvector) + embeddings e geração (Gemini) = RAG
const crypto = require('crypto');
const FAQ = require('./conhecimento');
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DIM = 768;
const SISTEMA = `Você é o assistente virtual da GameVault, uma loja de jogos de PlayStation, Xbox e PC. Responda em português do Brasil, de forma curta e simpática, usando SOMENTE as informações do CONTEXTO recuperado. Ao recomendar jogos, cite nome, plataforma e preço. Se o contexto não tiver a resposta, diga que não encontrou essa informação na base da loja e sugira falar pelo WhatsApp. Nunca invente jogos, preços ou políticas.`;

module.exports = (app, { supabase, redis, getProdutos, apenasAdmin }) => {
  const T = 'base_conhecimento';

  const gemini = async (modelo, metodo, corpo) => {
    if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY não configurada no .env');
    const r = await fetch(`${BASE}/${modelo}:${metodo}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(corpo) });
    const d = await r.json();
    if (!r.ok) throw new Error((d.error && d.error.message) || `Erro ${r.status} na API Gemini`);
    return d;
  };

  // 1) Embedding: texto -> vetor de 768 números (perguntas repetidas vêm do cache Redis)
  const embed = async (texto, cache = false) => {
    const k = 'emb:' + crypto.createHash('sha1').update(texto).digest('hex');
    if (cache && redis) { const c = await redis.get(k); if (c) return JSON.parse(c); }
    const d = await gemini('gemini-embedding-001', 'embedContent', { content: { parts: [{ text: texto }] }, outputDimensionality: DIM });
    const v = ((d.embedding && d.embedding.values) || (d.embeddings && d.embeddings[0].values) || []).slice(0, DIM);
    if (v.length !== DIM) throw new Error('Embedding inválido retornado pela API');
    if (cache && redis) await redis.set(k, JSON.stringify(v), { EX: 3600 });
    return v;
  };

  // 2) Recuperação: busca por similaridade de cosseno no pgvector
  const buscar = async (q, qtd = 4) => {
    const { data, error } = await supabase.rpc('buscar_conhecimento', { query_embedding: await embed(q, true), qtd });
    if (error) throw new Error(error.message);
    return data;
  };

  const textoJogo = (p) => `Jogo: ${p.nome}. Plataforma: ${p.plataforma}. Gênero: ${p.genero || 'não informado'}. Ano de lançamento: ${p.ano || 'não informado'}. Desenvolvedora: ${p.desenvolvedora || 'não informada'}. Classificação indicativa: ${p.classificacao || 'não informada'}. Preço: R$ ${Number(p.preco).toFixed(2).replace('.', ',')}. Descrição: ${p.descricao || ''}`;
  const partir = (t, max = 700) => { const out = []; let at = '';
    for (const par of t.split(/\n\s*\n/)) { if ((at + par).length > max && at) { out.push(at.trim()); at = ''; } at += par + '\n\n'; }
    if (at.trim()) out.push(at.trim()); return out; };
  const inserir = async (linhas) => { const { error } = await supabase.from(T).insert(linhas); if (error) throw new Error(error.message); };

  const indexarJogo = async (p) => {
    const texto = textoJogo(p), ref = String(p._id), emb = await embed(texto);
    await supabase.from(T).delete().eq('tipo', 'jogo').eq('ref_id', ref);
    await inserir({ tipo: 'jogo', ref_id: ref, titulo: p.nome, conteudo: texto, embedding: emb });
  };
  const removerJogo = async (ref) => { await supabase.from(T).delete().eq('tipo', 'jogo').eq('ref_id', ref); };
  const reindexarTudo = async () => {
    const jogos = await getProdutos().find().toArray(), linhas = [];
    for (const p of jogos) linhas.push({ tipo: 'jogo', ref_id: String(p._id), titulo: p.nome, conteudo: textoJogo(p), embedding: await embed(textoJogo(p)) });
    for (const f of FAQ) linhas.push({ tipo: 'faq', titulo: f.titulo, conteudo: f.conteudo, embedding: await embed(`${f.titulo}. ${f.conteudo}`) });
    const { error } = await supabase.from(T).delete().in('tipo', ['jogo', 'faq']);
    if (error) throw new Error(error.message);
    await inserir(linhas);
    return { jogos: jogos.length, faq: FAQ.length };
  };

  if (app) {
    const seguro = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { console.error('RAG:', e.message); res.status(502).json({ erro: e.message }); } };
    const fonte = (f) => ({ id: f.id, tipo: f.tipo, ref_id: f.ref_id, titulo: f.titulo, conteudo: f.conteudo.slice(0, 300), similaridade: f.similaridade });

    app.get('/api/busca-semantica', seguro(async (req, res) => {
      const q = String(req.query.q || '').trim().slice(0, 300);
      if (!q) return res.status(400).json({ erro: 'Informe um texto para buscar' });
      res.json((await buscar(q, 5)).map(fonte));
    }));

    // 3) RAG: recupera trechos -> monta o prompt com o contexto -> gera a resposta
    app.post('/api/chat', seguro(async (req, res) => {
      const pergunta = String(req.body.pergunta || '').trim().slice(0, 500);
      if (!pergunta) return res.status(400).json({ erro: 'Digite uma pergunta' });
      const h = (Array.isArray(req.body.historico) ? req.body.historico : []).slice(-6);
      const ultima = [...h].reverse().find((x) => x.role === 'user');
      const fontes = (await buscar(ultima ? `${String(ultima.text).slice(0, 200)} ${pergunta}` : pergunta, 4)).map(fonte);
      const contexto = fontes.map((f, i) => `[${i + 1}] (${f.tipo}) ${f.titulo}\n${f.conteudo}`).join('\n\n');
      const conversa = h.map((x) => `${x.role === 'model' ? 'Assistente' : 'Cliente'}: ${String(x.text || '').slice(0, 400)}`).join('\n');
      const prompt = `CONTEXTO RECUPERADO DA BASE DA LOJA:\n${contexto}\n\n${conversa ? 'CONVERSA ANTERIOR:\n' + conversa + '\n\n' : ''}PERGUNTA DO CLIENTE: ${pergunta}`;
      try {
        const d = await gemini(process.env.GEMINI_MODEL || 'gemini-2.5-flash-lite', 'generateContent', {
          systemInstruction: { parts: [{ text: SISTEMA }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3 } });
        const resposta = ((d.candidates && d.candidates[0] && d.candidates[0].content.parts) || []).map((p) => p.text || '').join('').trim();
        res.json({ resposta: resposta || 'Não consegui formular uma resposta agora.', fontes });
      } catch (e) {
        console.error('RAG (geração):', e.message);
        res.json({ resposta: `A IA não respondeu agora (${e.message.slice(0, 120)}). Veja abaixo os trechos que a busca vetorial recuperou.`, fontes, erroIA: true });
      }
    }));

    app.get('/api/admin/rag', apenasAdmin, seguro(async (req, res) => {
      const { data, error } = await supabase.from(T).select('id,tipo,titulo,conteudo').order('id', { ascending: false }).limit(300);
      if (error) throw new Error(error.message);
      const contagem = {}; data.forEach((d) => (contagem[d.tipo] = (contagem[d.tipo] || 0) + 1));
      res.json({ contagem, itens: data.slice(0, 60).map((d) => ({ ...d, conteudo: d.conteudo.slice(0, 140) })) });
    }));
    app.post('/api/admin/rag/doc', apenasAdmin, seguro(async (req, res) => {
      const titulo = String(req.body.titulo || '').trim(), texto = String(req.body.conteudo || '').trim();
      if (!titulo || texto.length < 10) return res.status(400).json({ erro: 'Informe um título e um texto com pelo menos 10 caracteres' });
      const partes = partir(texto), linhas = [];
      for (const [i, c] of partes.entries()) linhas.push({ tipo: 'doc', titulo: partes.length > 1 ? `${titulo} (${i + 1}/${partes.length})` : titulo, conteudo: c, embedding: await embed(`${titulo}. ${c}`) });
      await inserir(linhas);
      res.status(201).json({ trechos: linhas.length });
    }));
    app.post('/api/admin/rag/reindexar', apenasAdmin, seguro(async (req, res) => res.json(await reindexarTudo())));
    app.delete('/api/admin/rag/:id', apenasAdmin, seguro(async (req, res) => {
      await supabase.from(T).delete().eq('id', Number(req.params.id)); res.json({ ok: true });
    }));
  }
  return { indexarJogo, removerJogo, reindexarTudo };
};
