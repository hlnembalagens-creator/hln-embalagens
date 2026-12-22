-- Impede cadastro duplicado de produto: mesma medida/tipo/marca (chave) ou mesmo nome normalizado.
-- Rodar DEPOIS de zerar o catálogo (os índices únicos falhariam com os duplicados atuais).
-- A função calc_chave_produto já existe (migração backup_produtos_catalogo_20261222) e espelha
-- admin/js/estoque-core.js (chaveProduto).
alter table produtos_catalogo add column if not exists chave_produto text;

create or replace function public.trg_produtos_chave() returns trigger language plpgsql set search_path = public as $$
begin
  new.chave_produto := public.calc_chave_produto(new.nome_produto);
  return new;
end $$;

drop trigger if exists trg_produtos_chave on produtos_catalogo;
create trigger trg_produtos_chave before insert or update of nome_produto on produtos_catalogo
  for each row execute function public.trg_produtos_chave();

create unique index if not exists ux_produtos_chave on produtos_catalogo (chave_produto) where chave_produto is not null;
create unique index if not exists ux_produtos_nome_normalizado on produtos_catalogo (regexp_replace(upper(translate(nome_produto, 'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç', 'AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc')), '[^A-Z0-9]', '', 'g'));
