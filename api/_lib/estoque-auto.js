// Importação AUTOMÁTICA de NF/romaneio no estoque (sem validação manual quando tudo confere).
// Fluxo: fornecedor pelo CNPJ/nome -> cada item vira uma especificação (tipo, medidas, marca do fornecedor)
// -> acha o produto de MESMA especificação no catálogo (ou cria com nome padrão) -> soma o estoque e
// atualiza o custo (com IPI do fornecedor) -> lança as parcelas no financeiro (sem duplicar).
// O PREÇO DE VENDA nunca é mexido aqui: é alimentado à mão no Estoque (só embalagem nova nasce com o
// preço do fator, como já era). Se qualquer conferência falhar, NADA é gravado e o documento fica
// pendente para revisão, com o motivo.

var core = require('../../admin/js/estoque-core.js');

var SUPABASE_URL = 'https://tuuwszzjxxqjgfyncnhn.supabase.co';
var LIMITE_VARIACAO_CUSTO = 0.6;   // custo novo > 60% diferente do atual = provável leitura errada
var JANELA_DUPLICIDADE_DIAS = 60;

function cab(prefer) {
  var k = process.env.SUPABASE_SERVICE_ROLE_KEY;
  var h = { apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' };
  if (prefer) h.Prefer = prefer;
  return h;
}
async function rest(caminho, opc) {
  opc = opc || {};
  var r = await fetch(SUPABASE_URL + '/rest/v1/' + caminho, { method: opc.method || 'GET', headers: cab(opc.prefer), body: opc.body ? JSON.stringify(opc.body) : undefined });
  var t = await r.text();
  if (!r.ok) throw new Error('Banco (' + caminho.split('?')[0] + '): ' + t.slice(0, 250));
  return t ? JSON.parse(t) : null;
}
function digitos(s) { return String(s || '').replace(/\D/g, ''); }
function num(v) { var n = parseFloat(v); return isNaN(n) ? 0 : n; }
function arred2(n) { return Math.round(n * 100) / 100; }
function custoComIpi(preco, ipi) { return Math.ceil(Math.round(preco * (1 + ipi / 100) * 100 * 1e6) / 1e6) / 100; }

function ncmDoTipo(spec, cfg) {
  if (spec.tipo === 'E') return cfg.ncm_etiqueta || null;
  if (spec.tipo === 'B') return cfg.ncm_bobina_pdv || null;
  if (spec.material === 'MRP') return cfg.ncm_mrp || null;
  if (spec.material === 'NYLON POLI') return cfg.ncm_nylon_poli || null;
  return cfg.ncm_termoencolhivel || null;
}

function vendaEmbalagemPeloFator(spec, cfg) {
  if (spec.tipo !== 'V') return null;
  var chave = spec.material === 'MRP' ? 'mrp' : spec.material === 'NYLON POLI' ? 'nylon_poli' : 'termoencolhivel';
  var fator = num(cfg['fator_venda_' + chave]);
  if (!fator) return null;
  return (spec.largura / 100) * (spec.comprimento / 100) * spec.espessura * fator;
}

// Planeja tudo sem gravar. Devolve { ok, motivos[], plano }.
async function planejar(dados) {
  var motivos = [];
  var itens = (dados && dados.itens) || [];
  var doc = (dados && dados.documento) || {};
  var forn = (dados && dados.fornecedor) || {};
  var parcelas = ((dados && dados.pagamento && dados.pagamento.parcelas) || []).filter(function (p) { return num(p.valor) > 0; });
  var totalDoc = num(dados && dados.valor_total_documento);

  if (!itens.length) return { ok: true, descartar: true, motivos: ['Documento sem itens (ex.: boleto): nada a lançar no estoque.'] };

  var somaItens = itens.reduce(function (a, i) { return a + num(i.valor_total); }, 0);
  if (totalDoc && Math.abs(somaItens - totalDoc) > Math.max(1, totalDoc * 0.02)) {
    motivos.push('Soma dos itens (R$ ' + somaItens.toFixed(2) + ') não bate com o total do documento (R$ ' + totalDoc.toFixed(2) + ').');
  }
  itens.forEach(function (i, n) {
    if (!(num(i.quantidade) > 0)) motivos.push('Item ' + (n + 1) + ' sem quantidade válida.');
    if (num(i.valor_unitario) > 0 && num(i.quantidade) > 0 && Math.abs(num(i.quantidade) * num(i.valor_unitario) - num(i.valor_total)) > Math.max(0.5, num(i.valor_total) * 0.02)) {
      motivos.push('Item ' + (n + 1) + ': quantidade × valor unitário não bate com o valor total (leitura suspeita).');
    }
  });
  if (parcelas.length) {
    var somaP = parcelas.reduce(function (a, p) { return a + num(p.valor); }, 0);
    if (totalDoc && Math.abs(somaP - totalDoc) > Math.max(1, totalDoc * 0.02)) motivos.push('Parcelas (R$ ' + somaP.toFixed(2) + ') não batem com o total do documento.');
  }

  var cfgLinhas = await rest('configuracoes?select=chave,valor');
  var cfg = {}; cfgLinhas.forEach(function (c) { cfg[c.chave] = c.valor; });
  var fornecedores = await rest('clientes?select=id,razao_social,nome_fantasia,cnpj_cpf,marca_produto,ipi_percentual,tipo_fornecedor&eh_fornecedor=eq.true');
  var cnpj = digitos(forn.cnpj);
  var fornecedor = cnpj ? fornecedores.find(function (f) { return digitos(f.cnpj_cpf) === cnpj; }) : null;
  if (!fornecedor) {
    var nomeBusca = core.nomeNormalizadoUnico(forn.nome_fantasia || forn.razao_social || '');
    if (nomeBusca.length >= 4) fornecedor = fornecedores.find(function (f) {
      var a = core.nomeNormalizadoUnico(f.razao_social), b = core.nomeNormalizadoUnico(f.nome_fantasia || '');
      return a.indexOf(nomeBusca) !== -1 || nomeBusca.indexOf(a) !== -1 || (b && (b.indexOf(nomeBusca) !== -1 || nomeBusca.indexOf(b) !== -1));
    }) || null;
  }
  // Romaneio do Altisvac chega como "GRUPO ALTIS"/"ALTIS GROUP": procura pela marca também.
  if (!fornecedor) {
    var palavras = String(forn.nome_fantasia || forn.razao_social || '').toUpperCase().split(/[^A-Z0-9]+/).filter(function (w) { return w.length >= 5; });
    fornecedor = fornecedores.find(function (f) {
      var m = String(f.marca_produto || '').toUpperCase();
      return m && palavras.some(function (w) { return m.indexOf(w) !== -1; });
    }) || null;
  }
  // Romaneio sem dados do fornecedor: se TODOS os itens são saco a vácuo e só existe um fornecedor desse tipo, é ele.
  if (!fornecedor) {
    var todosVacuo = itens.every(function (i) { var sp = core.especificacaoProduto(i.descricao); return sp && sp.tipo === 'V'; });
    var vacuos = fornecedores.filter(function (f) { return f.tipo_fornecedor === 'embalagem_vacuo'; });
    if (todosVacuo && vacuos.length === 1) fornecedor = vacuos[0];
  }
  if (!fornecedor) motivos.push('Fornecedor não identificado no cadastro (' + (forn.razao_social || forn.cnpj || 'sem nome') + ').');
  var marca = fornecedor && fornecedor.marca_produto ? String(fornecedor.marca_produto).toUpperCase() : '';
  if (fornecedor && !marca) motivos.push('Fornecedor sem marca cadastrada (' + fornecedor.razao_social + ').');

  var produtos = await rest('produtos_catalogo?select=id,nome_produto,codigo_produto,quantidade_estoque,preco_custo,preco_unitario,preco_fornecedor&limit=5000');
  var marcas = core.MARCAS_CHAVE_LISTA(fornecedores);
  var ipi = fornecedor ? num(fornecedor.ipi_percentual) : 0;

  var porChave = {};
  produtos.forEach(function (p) { var k = core.chaveProduto(p.nome_produto, marcas); if (k) porChave[k] = p; });
  var maxCodigo = produtos.reduce(function (a, p) { var n = parseInt(p.codigo_produto, 10); return !isNaN(n) && n > a ? n : a; }, 0);

  var acoes = [];
  var chavesNoDoc = {};
  itens.forEach(function (i, n) {
    var spec = core.especificacaoProduto(i.descricao, marcas);
    if (!spec) { motivos.push('Item ' + (n + 1) + ' ("' + i.descricao + '"): não consegui identificar tipo e medidas.'); return; }
    if (!marca) return;
    var chave = core.chaveDaEspecificacao(spec, marca);
    if (chavesNoDoc[chave]) { motivos.push('Item ' + (n + 1) + ' repete a mesma especificação de outro item do documento.'); return; }
    chavesNoDoc[chave] = true;
    var qtd = num(i.quantidade);
    var custoNF = num(i.valor_unitario);
    var custo = custoNF > 0 ? (ipi > 0 ? custoComIpi(custoNF, ipi) : custoNF) : null;
    var existente = porChave[chave];
    if (existente) {
      var custoAtual = num(existente.preco_custo);
      if (custo && custoAtual > 0 && Math.abs(custo - custoAtual) / custoAtual > LIMITE_VARIACAO_CUSTO) {
        motivos.push('Item ' + (n + 1) + ': custo R$ ' + custo.toFixed(2) + ' muito diferente do atual R$ ' + custoAtual.toFixed(2) + ' (' + existente.nome_produto + ').');
      }
      acoes.push({ tipo: 'atualizar', produto: existente, qtd: qtd, custo: custo, custoNF: custoNF, ipi: ipi, descricao: i.descricao });
    } else {
      maxCodigo += 1;
      acoes.push({
        tipo: 'criar', qtd: qtd, custo: custo, custoNF: custoNF, ipi: ipi, descricao: i.descricao,
        novo: {
          nome_produto: core.nomePadraoProduto(i.descricao, marca, marcas), codigo_produto: String(maxCodigo),
          quantidade_estoque: qtd, preco_custo: custo, preco_fornecedor: ipi > 0 && custoNF > 0 ? custoNF : null,
          ncm: ncmDoTipo(spec, cfg), preco_unitario: (function () { var v = vendaEmbalagemPeloFator(spec, cfg); return v != null ? v : null; })()
        }
      });
    }
  });

  // Documento repetido (mesmo fornecedor, mesmo total e mesmos itens) já processado recentemente.
  if (fornecedor && totalDoc) {
    var desde = new Date(Date.now() - JANELA_DUPLICIDADE_DIAS * 86400000).toISOString();
    var recentes = await rest('estoque_importacoes_pendentes?select=id,dados,status&status=eq.processado&created_at=gte.' + desde);
    var assinatura = function (d) { return (d.itens || []).map(function (i) { return core.nomeNormalizadoUnico(i.descricao) + ':' + num(i.quantidade); }).sort().join('|'); };
    var minha = assinatura(dados);
    var repetido = recentes.find(function (r) {
      var d = r.dados || {};
      return Math.abs(num(d.valor_total_documento) - totalDoc) < 0.01 && assinatura(d) === minha;
    });
    if (repetido) return { ok: true, descartar: true, motivos: ['Documento repetido: mesmo fornecedor, itens e total já lançados antes. Nada duplicado.'] };
  }

  return { ok: !motivos.length, motivos: motivos, plano: { fornecedor: fornecedor, acoes: acoes, parcelas: parcelas, totalDoc: totalDoc, doc: doc } };
}

async function aplicar(plano) {
  var resumo = { atualizados: 0, criados: 0, saidas: 0, saidas_ja_existiam: 0 };
  for (var i = 0; i < plano.acoes.length; i++) {
    var a = plano.acoes[i];
    if (a.tipo === 'atualizar') {
      var p = a.produto;
      var corpo = { quantidade_estoque: num(p.quantidade_estoque) + a.qtd };
      if (a.custo) { corpo.preco_custo = a.custo; if (a.ipi > 0) corpo.preco_fornecedor = a.custoNF; }
      await rest('produtos_catalogo?id=eq.' + p.id, { method: 'PATCH', prefer: 'return=minimal', body: corpo });
      resumo.atualizados++;
    } else {
      await rest('produtos_catalogo', { method: 'POST', prefer: 'return=minimal', body: a.novo });
      resumo.criados++;
    }
  }

  var f = plano.fornecedor;
  var nomeForn = f.razao_social + (f.nome_fantasia ? ' (' + f.nome_fantasia + ')' : '');
  var parcelas = plano.parcelas.length ? plano.parcelas : (plano.totalDoc ? [{ vencimento: null, valor: plano.totalDoc }] : []);
  var existentes = await rest('financeiro_saidas?select=id,data,valor,descricao&data=gte.' + new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10));
  for (var j = 0; j < parcelas.length; j++) {
    var par = parcelas[j];
    var data = par.vencimento || new Date().toISOString().slice(0, 10);
    var valor = num(par.valor);
    var ja = existentes.find(function (s) {
      var difDias = Math.abs((new Date(s.data) - new Date(data)) / 86400000);
      return Math.abs(num(s.valor) - valor) < 0.01 && difDias <= 20 && (core.nomeNormalizadoUnico(s.descricao).indexOf(core.nomeNormalizadoUnico(f.nome_fantasia || f.razao_social).slice(0, 8)) !== -1 || /FORNECEDOR|COMPRA/.test(core.nomeNormalizadoUnico(s.descricao)));
    });
    if (ja) { resumo.saidas_ja_existiam++; continue; }
    await rest('financeiro_saidas', { method: 'POST', prefer: 'return=minimal', body: { data: data, descricao: nomeForn + ' — compra de estoque', categoria: 'Fornecedor', valor: valor, observacao: 'Lançado automaticamente a partir da leitura de NF/romaneio.' } });
    resumo.saidas++;
  }
  return resumo;
}

// Processa um registro de estoque_importacoes_pendentes (objeto com id e dados). Nunca lança erro para quem chama.
async function processarPendenteAuto(pendente, opcoes) {
  opcoes = opcoes || {};
  try {
    var plano = await planejar(pendente.dados || {});
    var log = { em: new Date().toISOString(), motivos: plano.motivos };
    if (plano.descartar) {
      if (!opcoes.dryRun) await rest('estoque_importacoes_pendentes?id=eq.' + pendente.id, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'descartado', dados: Object.assign({}, pendente.dados, { auto: Object.assign(log, { resultado: 'descartado' }) }) } });
      return { resultado: 'descartado', motivos: plano.motivos };
    }
    if (!plano.ok) {
      if (!opcoes.dryRun) await rest('estoque_importacoes_pendentes?id=eq.' + pendente.id, { method: 'PATCH', prefer: 'return=minimal', body: { dados: Object.assign({}, pendente.dados, { auto: Object.assign(log, { resultado: 'revisar' }) }) } });
      return { resultado: 'revisar', motivos: plano.motivos };
    }
    if (opcoes.dryRun) return { resultado: 'ok', plano: plano.plano.acoes.map(function (a) { return { tipo: a.tipo, produto: a.produto ? a.produto.nome_produto : a.novo.nome_produto, qtd: a.qtd, custo: a.custo }; }) };
    var resumo = await aplicar(plano.plano);
    await rest('estoque_importacoes_pendentes?id=eq.' + pendente.id, { method: 'PATCH', prefer: 'return=minimal', body: { status: 'processado', processado_em: new Date().toISOString(), dados: Object.assign({}, pendente.dados, { auto: Object.assign(log, { resultado: 'processado', resumo: resumo }) }) } });
    return { resultado: 'processado', resumo: resumo };
  } catch (e) {
    return { resultado: 'erro', motivos: [e && e.message ? e.message : String(e)] };
  }
}

module.exports = { processarPendenteAuto: processarPendenteAuto, planejar: planejar };
