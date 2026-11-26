// Indexa jogos (MongoDB) e FAQ no banco vetorial: npm run indexar
require('dotenv').config();
const { MongoClient } = require('mongodb');
const { createClient } = require('@supabase/supabase-js');
(async () => {
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const m = await MongoClient.connect(process.env.MONGO_URI);
  const rag = require('./rag')(null, { supabase, redis: null, getProdutos: () => m.db('loja_games').collection('produtos') });
  try { const r = await rag.reindexarTudo(); console.log(`Indexados: ${r.jogos} jogos e ${r.faq} itens de FAQ.`); }
  catch (e) { console.error('Erro ao indexar:', e.message); }
  await m.close();
})();
