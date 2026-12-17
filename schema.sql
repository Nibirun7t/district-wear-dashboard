-- ============================================================
-- District Wear — banco de dados (Supabase / PostgreSQL)
-- ============================================================
-- Como usar: abra o Supabase > SQL Editor > New query,
-- cole TODO este arquivo e clique em "Run".
--
-- Este script é IDEMPOTENTE: pode ser executado de novo sem
-- apagar os dados já cadastrados. Ele cria o que falta e
-- recria as regras de acesso (policies) do mesmo jeito.
--
-- Valores em dinheiro são guardados em CENTAVOS (inteiro):
-- exemplo: R$ 49,90 = 4990. Isso evita erro de arredondamento.
--
-- Acesso: somente usuários logados (role "authenticated")
-- podem ler/gravar nas tabelas. São os dois sócios, com
-- acesso total. Quem não está logado ("anon") não acessa
-- nenhuma tabela. As fotos ficam num bucket público de
-- leitura (para a imagem aparecer no painel), mas só quem
-- está logado pode enviar, trocar ou apagar foto. Os
-- backups automáticos ficam num bucket PRIVADO ("backups"),
-- acessível somente por quem está logado.
-- ============================================================

-- Extensão usada para gerar os IDs (uuid) automaticamente.
create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1) TABELAS
-- ------------------------------------------------------------

-- Peças / produtos da loja (estoque).
create table if not exists public.products (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  category    text,
  size        text,
  color       text,
  cost_cents  integer not null default 0,   -- custo da peça, em centavos
  price_cents integer not null default 0,   -- preço de venda, em centavos
  stock       integer not null default 0,   -- quantidade em estoque
  min_stock   integer not null default 0,   -- estoque mínimo (alerta)
  image_url   text,                         -- link público da foto
  image_path  text,                         -- caminho da foto no Storage
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Clientes.
create table if not exists public.customers (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  contact    text,                          -- telefone/WhatsApp, por exemplo
  notes      text,                          -- observações
  created_at timestamptz not null default now()
);

-- Vendas realizadas.
-- product_id/customer_id viram NULL se a peça/cliente for apagado,
-- para a venda antiga não sumir do histórico.
create table if not exists public.sales (
  id               uuid primary key default gen_random_uuid(),
  product_id       uuid references public.products (id) on delete set null,
  customer_id      uuid references public.customers (id) on delete set null,
  customer_name    text,                    -- nome gravado na hora da venda
  qty              integer not null default 1,
  unit_price_cents integer not null default 0,
  discount_cents   integer not null default 0,
  total_cents      integer not null default 0,
  cost_cents       integer not null default 0,  -- custo total (p/ lucro)
  payment_method   text check (payment_method in ('especie', 'pix', 'credito', 'fiado')),
  received_cents   integer not null default 0,  -- valor recebido (espécie)
  change_cents     integer not null default 0,  -- troco
  installments     integer not null default 1,  -- parcelas (crédito)
  paid             boolean not null default true, -- false = fiado em aberto
  sold_at          timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

-- Despesas / contas a pagar.
create table if not exists public.expenses (
  id           uuid primary key default gen_random_uuid(),
  description  text,
  category     text,
  supplier     text,                        -- fornecedor
  amount_cents integer not null default 0,
  due_date     date,                        -- vencimento
  paid         boolean not null default false,
  paid_at      date,                        -- data do pagamento
  created_at   timestamptz not null default now()
);

-- Movimentações manuais do caixa (entrada/saída avulsas).
create table if not exists public.cash_movements (
  id           uuid primary key default gen_random_uuid(),
  kind         text check (kind in ('entrada', 'saida')),
  description  text,
  amount_cents integer not null default 0,
  created_at   timestamptz not null default now()
);

-- Encomendas / pedidos.
create table if not exists public.orders (
  id            uuid primary key default gen_random_uuid(),
  customer_name text,
  description   text,
  total_cents   integer not null default 0,
  deposit_cents integer not null default 0, -- entrada/sinal já pago
  due_date      date,                       -- data combinada de entrega
  status        text not null default 'pendente'
                check (status in ('pendente', 'entregue', 'cancelada')),
  created_at    timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2) ÍNDICES (deixam as buscas e listagens mais rápidas)
-- ------------------------------------------------------------
create index if not exists idx_products_name       on public.products (name);
create index if not exists idx_products_category   on public.products (category);
create index if not exists idx_customers_name      on public.customers (name);
create index if not exists idx_sales_sold_at       on public.sales (sold_at desc);
create index if not exists idx_sales_product_id    on public.sales (product_id);
create index if not exists idx_sales_customer_id   on public.sales (customer_id);
create index if not exists idx_sales_paid          on public.sales (paid);
create index if not exists idx_expenses_due_date   on public.expenses (due_date);
create index if not exists idx_expenses_paid       on public.expenses (paid);
create index if not exists idx_cash_created_at     on public.cash_movements (created_at desc);
create index if not exists idx_orders_status       on public.orders (status);
create index if not exists idx_orders_due_date     on public.orders (due_date);

-- ------------------------------------------------------------
-- 3) updated_at automático em products
--    Toda vez que uma peça é editada, updated_at vira "agora".
-- ------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at
  before update on public.products
  for each row
  execute function public.set_updated_at();

-- ------------------------------------------------------------
-- 4) SEGURANÇA DAS TABELAS (Row Level Security - RLS)
--    Com o RLS ligado, ninguém acessa nada sem uma policy.
--    Abaixo: só "authenticated" (logado) pode selecionar,
--    inserir, atualizar e apagar. "anon" (sem login) não
--    recebe nenhuma permissão nas tabelas.
-- ------------------------------------------------------------
alter table public.products       enable row level security;
alter table public.customers      enable row level security;
alter table public.sales          enable row level security;
alter table public.expenses       enable row level security;
alter table public.cash_movements enable row level security;
alter table public.orders         enable row level security;

-- Permissões básicas da API: logado pode usar as tabelas;
-- sem login (anon) não pode nada nelas. O RLS, logo abaixo,
-- é a segunda trava que confere linha por linha.
grant usage on schema public to authenticated;
grant select, insert, update, delete on
  public.products, public.customers, public.sales,
  public.expenses, public.cash_movements, public.orders
  to authenticated;
revoke all on
  public.products, public.customers, public.sales,
  public.expenses, public.cash_movements, public.orders
  from anon;

-- products: acesso total para quem está logado.
drop policy if exists "products_select_authenticated" on public.products;
create policy "products_select_authenticated" on public.products
  for select to authenticated using (true);
drop policy if exists "products_insert_authenticated" on public.products;
create policy "products_insert_authenticated" on public.products
  for insert to authenticated with check (true);
drop policy if exists "products_update_authenticated" on public.products;
create policy "products_update_authenticated" on public.products
  for update to authenticated using (true) with check (true);
drop policy if exists "products_delete_authenticated" on public.products;
create policy "products_delete_authenticated" on public.products
  for delete to authenticated using (true);

-- customers: acesso total para quem está logado.
drop policy if exists "customers_select_authenticated" on public.customers;
create policy "customers_select_authenticated" on public.customers
  for select to authenticated using (true);
drop policy if exists "customers_insert_authenticated" on public.customers;
create policy "customers_insert_authenticated" on public.customers
  for insert to authenticated with check (true);
drop policy if exists "customers_update_authenticated" on public.customers;
create policy "customers_update_authenticated" on public.customers
  for update to authenticated using (true) with check (true);
drop policy if exists "customers_delete_authenticated" on public.customers;
create policy "customers_delete_authenticated" on public.customers
  for delete to authenticated using (true);

-- sales: acesso total para quem está logado.
drop policy if exists "sales_select_authenticated" on public.sales;
create policy "sales_select_authenticated" on public.sales
  for select to authenticated using (true);
drop policy if exists "sales_insert_authenticated" on public.sales;
create policy "sales_insert_authenticated" on public.sales
  for insert to authenticated with check (true);
drop policy if exists "sales_update_authenticated" on public.sales;
create policy "sales_update_authenticated" on public.sales
  for update to authenticated using (true) with check (true);
drop policy if exists "sales_delete_authenticated" on public.sales;
create policy "sales_delete_authenticated" on public.sales
  for delete to authenticated using (true);

-- expenses: acesso total para quem está logado.
drop policy if exists "expenses_select_authenticated" on public.expenses;
create policy "expenses_select_authenticated" on public.expenses
  for select to authenticated using (true);
drop policy if exists "expenses_insert_authenticated" on public.expenses;
create policy "expenses_insert_authenticated" on public.expenses
  for insert to authenticated with check (true);
drop policy if exists "expenses_update_authenticated" on public.expenses;
create policy "expenses_update_authenticated" on public.expenses
  for update to authenticated using (true) with check (true);
drop policy if exists "expenses_delete_authenticated" on public.expenses;
create policy "expenses_delete_authenticated" on public.expenses
  for delete to authenticated using (true);

-- cash_movements: acesso total para quem está logado.
drop policy if exists "cash_movements_select_authenticated" on public.cash_movements;
create policy "cash_movements_select_authenticated" on public.cash_movements
  for select to authenticated using (true);
drop policy if exists "cash_movements_insert_authenticated" on public.cash_movements;
create policy "cash_movements_insert_authenticated" on public.cash_movements
  for insert to authenticated with check (true);
drop policy if exists "cash_movements_update_authenticated" on public.cash_movements;
create policy "cash_movements_update_authenticated" on public.cash_movements
  for update to authenticated using (true) with check (true);
drop policy if exists "cash_movements_delete_authenticated" on public.cash_movements;
create policy "cash_movements_delete_authenticated" on public.cash_movements
  for delete to authenticated using (true);

-- orders: acesso total para quem está logado.
drop policy if exists "orders_select_authenticated" on public.orders;
create policy "orders_select_authenticated" on public.orders
  for select to authenticated using (true);
drop policy if exists "orders_insert_authenticated" on public.orders;
create policy "orders_insert_authenticated" on public.orders
  for insert to authenticated with check (true);
drop policy if exists "orders_update_authenticated" on public.orders;
create policy "orders_update_authenticated" on public.orders
  for update to authenticated using (true) with check (true);
drop policy if exists "orders_delete_authenticated" on public.orders;
create policy "orders_delete_authenticated" on public.orders
  for delete to authenticated using (true);

-- ------------------------------------------------------------
-- 5) STORAGE — fotos das peças
--    Bucket "product-photos", público para LEITURA (a foto
--    aparece no painel pelo link). Enviar/trocar/apagar foto:
--    só quem está logado.
--    Atenção: foto em bucket público pode ser vista por quem
--    tiver o link direto dela. Não envie foto de documento,
--    comprovante com dados pessoais etc. para este bucket.
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('product-photos', 'product-photos', true)
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public;

-- Leitura pública das fotos deste bucket.
drop policy if exists "product_photos_public_read" on storage.objects;
create policy "product_photos_public_read" on storage.objects
  for select to public
  using (bucket_id = 'product-photos');

-- Enviar foto: só logado.
drop policy if exists "product_photos_insert_authenticated" on storage.objects;
create policy "product_photos_insert_authenticated" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-photos');

-- Trocar/atualizar foto: só logado.
drop policy if exists "product_photos_update_authenticated" on storage.objects;
create policy "product_photos_update_authenticated" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-photos')
  with check (bucket_id = 'product-photos');

-- Apagar foto: só logado.
drop policy if exists "product_photos_delete_authenticated" on storage.objects;
create policy "product_photos_delete_authenticated" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-photos');

-- ------------------------------------------------------------
-- 6) STORAGE — backups automáticos (bucket PRIVADO)
--    Bucket "backups", public = false: ninguém acessa sem
--    login, e não existe link público para os arquivos.
--    Somente usuários autenticados (os sócios) podem listar,
--    baixar, enviar e apagar cópias. O painel guarda aqui um
--    JSON completo da loja a cada alteração (com debounce),
--    uma cópia diária ao abrir, mantendo as últimas 50.
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('backups', 'backups', false)
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public;

-- Listar/baixar cópias: só logado.
drop policy if exists "backups_select_authenticated" on storage.objects;
create policy "backups_select_authenticated" on storage.objects
  for select to authenticated
  using (bucket_id = 'backups');

-- Enviar cópia: só logado.
drop policy if exists "backups_insert_authenticated" on storage.objects;
create policy "backups_insert_authenticated" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'backups');

-- Atualizar cópia: só logado.
drop policy if exists "backups_update_authenticated" on storage.objects;
create policy "backups_update_authenticated" on storage.objects
  for update to authenticated
  using (bucket_id = 'backups')
  with check (bucket_id = 'backups');

-- Apagar cópias antigas (poda das 50): só logado.
drop policy if exists "backups_delete_authenticated" on storage.objects;
create policy "backups_delete_authenticated" on storage.objects
  for delete to authenticated
  using (bucket_id = 'backups');

-- ============================================================
-- Fim. Se apareceu "Success" no SQL Editor, deu certo.
-- Próximos passos estão no README.md (criar os dois usuários,
-- desligar o cadastro público e preencher o config.js).
-- ============================================================
