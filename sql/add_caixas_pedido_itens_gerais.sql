-- Caixas informadas na venda de etiquetas (ex: 68 rolos em 2 caixas = 2 cx de 33 + 2 rolos).
alter table pedido_itens_gerais add column if not exists caixas integer;
