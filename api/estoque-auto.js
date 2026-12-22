// Função serverless (Vercel) — roda a importação automática de NF/romaneio nos documentos que ficaram
// pendentes. Só Administrador (admin/ADM 1). Com dryRun: true só mostra o que faria.

var usuarioAdmin = require('./_lib/admin-auth').usuarioAdmin;
var processarPendenteAuto = require('./_lib/estoque-auto').processarPendenteAuto;

var SUPABASE_URL = 'https://tuuwszzjxxqjgfyncnhn.supabase.co';

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Método não permitido.' }); return; }
  var body = req.body || {};
  if (!(await usuarioAdmin(body.accessToken))) { res.status(401).json({ error: 'Sessão inválida ou sem permissão.' }); return; }
  var key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) { res.status(500).json({ error: 'Servidor sem SUPABASE_SERVICE_ROLE_KEY.' }); return; }

  try {
    var resp = await fetch(SUPABASE_URL + '/rest/v1/estoque_importacoes_pendentes?select=id,nome_arquivo,dados&status=eq.pendente&order=created_at.asc&limit=30', {
      headers: { apikey: key, Authorization: 'Bearer ' + key }
    });
    var pendentes = await resp.json();
    if (!resp.ok) throw new Error('Não consegui listar os pendentes.');
    var resultados = [];
    for (var i = 0; i < pendentes.length; i++) {
      var r = await processarPendenteAuto(pendentes[i], { dryRun: !!body.dryRun });
      resultados.push({ arquivo: pendentes[i].nome_arquivo, resultado: r.resultado, motivos: r.motivos || [], resumo: r.resumo || null, plano: r.plano || null });
    }
    res.status(200).json({ ok: true, dryRun: !!body.dryRun, resultados: resultados });
  } catch (e) {
    res.status(500).json({ error: e && e.message ? e.message : String(e) });
  }
};
