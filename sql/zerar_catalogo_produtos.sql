-- Zerar o catálogo de produtos para recomeçar a alimentação (custo, estoque e preço de venda à mão).
-- Backup já feito em produtos_catalogo_backup_20261222 (206 produtos). Itens de pedidos antigos mantêm
-- nome e preço (só perdem o vínculo com o cadastro).
delete from produtos_catalogo;
