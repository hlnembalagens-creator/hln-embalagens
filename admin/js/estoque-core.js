// Identidade de produto para o catálogo/estoque: dois cadastros com a mesma CHAVE são o mesmo produto
// (mesma medida, tipo e marca do fornecedor), mesmo que o nome esteja escrito diferente
// ("ETQ TERMICA 60X00 30M" = "Etiqueta térmica - 60X Continua - 30M"). Usada na tela (evitar duplicar),
// na leitura automática de NF e espelhada no banco (função calc_chave_produto + índice único).

var MARCAS_CHAVE = ['THERMO', 'CAPITAL', 'ALTISVAC', 'BRASIL PDV'];

function semAcentoCaixaAlta(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
}

// Marca do fornecedor que aparece no nome (a primeira da lista) e o nome sem ela.
function separarMarcaDoNome(nome, marcas) {
  var t = semAcentoCaixaAlta(nome);
  var achada = '';
  (marcas || MARCAS_CHAVE).forEach(function (m) {
    var mm = semAcentoCaixaAlta(m);
    if (!achada && mm && t.indexOf(mm) !== -1) {
      achada = mm;
      t = t.replace(new RegExp('\\s*-?\\s*' + mm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g'), ' ');
    }
  });
  return { marca: achada, texto: t };
}

// Especificação lida do nome: { tipo: 'V'|'E'|'B', ... } ou null quando não dá para identificar.
function especificacaoProduto(nome, marcas) {
  var sep = separarMarcaDoNome(nome, marcas);
  var t = sep.texto;

  if (/ETIQUETA|ETQ/.test(t)) {
    var d = t.match(/(\d{2,3})\s*X\s*(\d{1,3}|CONT[A-Z.]*)/);
    var m = t.match(/(\d{2})\s*(?:MTS?|METROS?|M)(?![A-Z])/);
    if (!d || !m) return null;
    var h = /^(0+|CONT.*)$/.test(d[2]) ? 'C' : String(parseInt(d[2], 10));
    return { tipo: 'E', largura: parseInt(d[1], 10), altura: h, metragem: parseInt(m[1], 10), marca: sep.marca };
  }

  if (/BOBINA|PDV/.test(t)) {
    var d2 = t.match(/(\d{2,3})\s*X\s*(\d{2,3})/);
    var m2 = t.match(/(\d{2})\s*(?:MTS?|METROS?|M)(?![A-Z])/);
    if (!d2 || !m2) return null;
    return { tipo: 'B', largura: parseInt(d2[1], 10), altura: String(parseInt(d2[2], 10)), metragem: parseInt(m2[1], 10), marca: sep.marca };
  }

  var mat = /NYLON|NYON|POLI/.test(t) ? 'NYLON POLI' : /MRP/.test(t) ? 'MRP' : /TERM/.test(t) ? 'TERMOENCOLHIVEL' : null;
  if (mat) {
    var nums = (t.replace(/0,(?=\d)/g, '').match(/\d+/g) || []).map(function (n) { return parseInt(n, 10); });
    if (nums.length < 3) return null;
    var esp = nums[2];
    if (esp > 0 && esp < 50) esp = esp * 10;
    return { tipo: 'V', material: mat, largura: Math.min(nums[0], nums[1]), comprimento: Math.max(nums[0], nums[1]), espessura: esp, marca: sep.marca };
  }
  return null;
}

function chaveDaEspecificacao(s, marcaForcada) {
  if (!s) return null;
  var marca = marcaForcada != null ? semAcentoCaixaAlta(marcaForcada) : s.marca;
  if (s.tipo === 'V') return ['V', s.material, s.largura, s.comprimento, s.espessura, marca].join('|');
  return [s.tipo, s.largura, s.altura, s.metragem, marca].join('|');
}

function chaveProduto(nome, marcas) {
  return chaveDaEspecificacao(especificacaoProduto(nome, marcas));
}

// Nome padrão para produtos criados automaticamente (leitura de NF).
function nomePadraoProduto(nome, marca, marcas) {
  var s = especificacaoProduto(nome, marcas);
  var sufixo = marca ? ' - ' + String(marca).toUpperCase() : '';
  if (!s) return null;
  if (s.tipo === 'V') return s.material + ' ' + s.largura + 'X' + s.comprimento + 'X' + s.espessura + sufixo;
  if (s.tipo === 'E') return 'Etiqueta Térmica ' + s.largura + 'x' + (s.altura === 'C' ? 'Contínua' : s.altura) + ' - ' + s.metragem + 'M' + sufixo;
  return 'Bobina Térmica PDV ' + s.largura + 'x' + s.altura + ' - ' + s.metragem + 'M' + sufixo;
}

function nomeNormalizadoUnico(nome) {
  return semAcentoCaixaAlta(nome).replace(/[^A-Z0-9]/g, '');
}

// Procura, na lista de produtos, um que seja o mesmo (mesma chave ou mesmo nome normalizado).
function acharProdutoDuplicado(nome, produtos, ignorarId, marcas) {
  var chave = chaveProduto(nome, marcas);
  var norm = nomeNormalizadoUnico(nome);
  return (produtos || []).find(function (p) {
    if (ignorarId && p.id === ignorarId) return false;
    if (nomeNormalizadoUnico(p.nome_produto) === norm) return true;
    return chave && chaveProduto(p.nome_produto, marcas) === chave;
  }) || null;
}

// Marcas conhecidas + as cadastradas nos fornecedores (marca_produto).
function MARCAS_CHAVE_LISTA(fornecedores) {
  var lista = MARCAS_CHAVE.slice();
  (fornecedores || []).forEach(function (f) {
    var m = String((f && f.marca_produto) || '').trim().toUpperCase();
    if (m && lista.indexOf(m) === -1) lista.push(m);
  });
  return lista;
}

if (typeof module !== 'undefined') {
  module.exports = { MARCAS_CHAVE: MARCAS_CHAVE, MARCAS_CHAVE_LISTA: MARCAS_CHAVE_LISTA, chaveDaEspecificacao: chaveDaEspecificacao, chaveProduto: chaveProduto, especificacaoProduto: especificacaoProduto, nomePadraoProduto: nomePadraoProduto, acharProdutoDuplicado: acharProdutoDuplicado, nomeNormalizadoUnico: nomeNormalizadoUnico, separarMarcaDoNome: separarMarcaDoNome };
}
