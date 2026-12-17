# District Wear — painel da loja (guia de instalação)

Este painel é um site simples (hospedado de graça no **GitHub Pages**) que guarda os dados na nuvem no **Supabase** (também grátis): peças, estoque, vendas, clientes, fiado, despesas, caixa e encomendas, com foto das peças.

Você e seu sócio entram com e-mail e senha, cada um no seu iPhone, e os dois veem os mesmos dados, atualizados. Ninguém mais consegue entrar: só existem os dois usuários que você criar, e o cadastro de gente nova fica desligado.

> **Resumo do que você vai fazer:** criar o banco no Supabase → rodar um arquivo (`schema.sql`) → criar os dois logins → copiar duas informações para o arquivo `config.js` → subir os arquivos no GitHub → abrir o link no iPhone e colocar na tela de início.
>
> Faça com calma, na ordem. Se travar em algum passo, veja "Problemas comuns" no final. Os menus dos sites são em inglês; neste guia o nome do botão aparece em inglês, do jeito que está na tela.

Arquivos do painel:

| Arquivo | Para que serve |
|---|---|
| `index.html` | a página do painel |
| `app.js` | o funcionamento do painel |
| `styles.css` | o visual |
| `config.js` | onde você cola o endereço e a chave do seu Supabase (passo 4) |
| `manifest.json` e `icon.svg` | nome e ícone do painel na tela de início do iPhone |
| `schema.sql` | o arquivo que cria o banco de dados (passo 2) — não precisa ir para o GitHub |
| `README.md` | este guia |

---

## Passo 1 — Criar a conta e o projeto no Supabase (grátis)

1. No computador (é mais fácil que no celular), abra [supabase.com](https://supabase.com) e clique em **Start your project** (ou **Sign in**).
2. Crie a conta — pode entrar com a conta do GitHub ou com e-mail e senha. Guarde bem esse login: é ele que manda no banco da loja.
3. Clique em **New project** (novo projeto).
4. Preencha:
   - **Name:** `district-wear` (ou outro nome que você quiser).
   - **Database password:** crie uma senha forte para o banco. **Anote e guarde num lugar seguro** (não é a senha que você vai usar no dia a dia no painel; é uma senha de emergência do banco).
   - **Region:** se aparecer opção no Brasil (South America / São Paulo), escolha ela; senão, deixe a que vier.
   - **Plan:** **Free** (grátis).
5. Clique em **Create new project** e espere alguns minutos até o projeto ficar pronto (a tela avisa quando terminar).

## Passo 2 — Criar as tabelas rodando o `schema.sql`

1. Dentro do projeto no Supabase, no menu da esquerda, clique em **SQL Editor**.
2. Clique em **New query**.
3. Abra o arquivo `schema.sql` no seu computador, copie **tudo** (Ctrl+A, depois Ctrl+C) e cole na caixa grande do SQL Editor (Ctrl+V).
4. Clique no botão **Run** (canto inferior direito, ou Ctrl+Enter).
5. Se aparecer **Success** (sucesso), deu certo: as tabelas de peças, clientes, vendas, despesas, caixa e encomendas foram criadas, junto com o espaço das fotos e as regras de segurança.

> Pode rodar de novo se precisar (por exemplo, se ficar na dúvida se rodou): o arquivo foi feito para não apagar nada que já esteja cadastrado.

## Passo 3 — Criar os dois logins (você e seu sócio) e fechar a porta

1. No menu da esquerda do Supabase, clique em **Authentication**.
2. Clique em **Users** e depois em **Add user** → **Create new user**.
3. Cadastre o primeiro usuário: **e-mail** e **senha** (essa é a senha do dia a dia, para entrar no painel). Se aparecer a opção **Auto Confirm User**, deixe marcada/ativada, para o usuário já nascer liberado.
4. Repita o processo para o segundo usuário (seu sócio), com o e-mail e a senha dele. Cada um com a sua senha — não compartilhem a mesma.
5. Agora **desligue o cadastro público**, para ninguém de fora conseguir criar conta:
   - Ainda em **Authentication**, procure **Settings** (ou **Sign In / Providers**, dependendo da versão da tela).
   - Desative a opção **Allow new users to sign up** (permitir novos cadastros). Em algumas telas ela aparece como **Enable email sign ups** dentro das configurações de e-mail — desative também.
   - Salve, se houver botão **Save**.

Pronto: só você e seu sócio existem no sistema, e ninguém mais consegue se cadastrar. Se um dia precisar trocar uma senha, é aqui em **Authentication > Users** que você redefine.

## Passo 4 — Pegar o endereço e a chave, e preencher o `config.js`

1. No Supabase, clique na engrenagem **Settings** (canto inferior esquerdo) e depois em **API**. (Se o menu estiver diferente, procure por **API Keys** / **Data API** — é o mesmo lugar.)
2. Copie duas informações:
   - **Project URL** — um endereço parecido com `https://abcdefgh.supabase.co`.
   - **anon public** — uma chave longa (na parte **Project API keys**). É a chave com o nome **anon** / **public**.
3. Abra o arquivo `config.js` no bloco de notas (ou editor de texto) e deixe ele assim, trocando pelos valores que você copiou:

```js
window.DISTRICT_WEAR_CONFIG = {
  SUPABASE_URL: "https://abcdefgh.supabase.co",
  SUPABASE_ANON_KEY: "cole-aqui-a-chave-anon-public"
};
```

4. Salve o arquivo.

> **Isso é seguro?** Sim. A chave **anon public** foi feita para ficar no site, à vista: quem protege os dados são as regras de segurança (RLS) criadas no passo 2, que só liberam as tabelas para quem está logado. O que você **nunca** pode colocar no site nem mandar para ninguém é a chave **service_role** (a outra chave que aparece na mesma tela) — ela ignora todas as travas. Não copie ela para lugar nenhum.

## Passo 5 — Publicar o site no GitHub Pages (grátis)

1. Abra [github.com](https://github.com), entre na sua conta e clique no **+** (canto superior direito) → **New repository**.
2. Em **Repository name**, escreva `district-wear`. Deixe **Public** marcado (no plano grátis, o site só publica a partir de repositório público — por isso o passo 4 avisa para nunca colocar senha nem a chave `service_role` nos arquivos; a chave `anon` pode ficar). Não marque nenhuma opção extra e clique em **Create repository**.
3. Na página do repositório novo, clique no link **uploading an existing file** (ou em **Add file** → **Upload files**).
4. Arraste os arquivos do painel para a caixa de upload: `index.html`, `app.js`, `styles.css`, `manifest.json`, `icon.svg` e `config.js` (já preenchido no passo 4). O `schema.sql` e este `README.md` podem ir junto, sem problema — mas **não** envie backup com dados da loja nem anotação com senha.
5. Clique em **Commit changes** (confirmar o envio) e espere terminar.
6. Agora ligue o site: no repositório, clique em **Settings** (aba de cima) → **Pages** (menu da esquerda).
7. Em **Build and deployment** → **Source**, escolha **Deploy from a branch**. Em **Branch**, escolha **main** e a pasta **/ (root)**, e clique em **Save**.
8. Espere 1 a 3 minutos e atualize a página de **Settings > Pages**: vai aparecer o link do site, parecido com `https://seu-usuario.github.io/district-wear/`. Esse é o endereço do painel — guarde e mande para o seu sócio.

> **Quando quiser atualizar o painel depois** (arquivo novo, correção etc.): volte ao repositório, **Add file** → **Upload files**, envie os arquivos por cima e confirme em **Commit changes**. O site atualiza sozinho em poucos minutos.

## Passo 6 — Abrir no iPhone e colocar na tela de início (nos dois celulares)

1. No iPhone, abra o link do painel no **Safari** (precisa ser o Safari para o próximo passo funcionar).
2. Entre com o e-mail e a senha criados no passo 3. Confira se o painel abre e mostra as telas (estoque, vendas etc.).
3. Toque no botão **Compartilhar** (o quadradinho com a seta para cima, na barra de baixo do Safari).
4. Role as opções e toque em **Adicionar à Tela de Início**.
5. Confirme em **Adicionar**. Vai aparecer um ícone do painel junto dos seus apps — é só tocar nele para abrir, como um aplicativo.
6. Faça o mesmo no celular do seu sócio, com o login dele.

## Passo 7 — Como usar (resumo do dia a dia)

- **Cadastrar uma peça:** na parte de estoque/produtos, adicione a peça com nome, categoria, tamanho, cor, custo, preço de venda e quantidade. Tire ou escolha a **foto** da peça no cadastro — ela sobe para a nuvem e aparece para os dois.
- **Vender:** registre a venda escolhendo a peça e a quantidade; informe o cliente (se quiser), desconto e a forma de pagamento: **espécie** (o painel calcula o troco), **Pix**, **crédito** (com o número de parcelas) ou **fiado**. O estoque baixa automaticamente.
- **Fiado:** venda no fiado fica marcada como não paga. Quando o cliente pagar, marque a venda como paga para ela sair da lista de fiados em aberto.
- **Despesas e caixa:** lance as contas a pagar (com vencimento e fornecedor) e marque como pagas quando quitar. Entradas e saídas avulsas de dinheiro vão nas movimentações do caixa.
- **Encomendas:** cadastre o pedido com cliente, descrição, valor, entrada (sinal) e data combinada; depois mude o status para entregue ou cancelada.
- **Backup automático:** toda alteração na loja gera uma cópia de segurança sozinha (poucos segundos depois), guardada num espaço **privado** na nuvem que só quem tem login acessa; ao abrir o painel, se a última cópia tiver mais de 24 horas, ele faz outra. Ficam guardadas as **últimas 50 cópias**. Na aba **Backup** dá para ver a última cópia, baixar qualquer uma e restaurar (antes de restaurar, o painel guarda o estado atual). Além disso, de tempos em tempos, vale **exportar o JSON** e guardar fora da nuvem (seu e-mail, computador). **Não** suba esse arquivo para o GitHub — ele contém os dados da loja.

> Como os dados ficam na nuvem, o que um lança aparece para o outro. Combinem quem lança o quê para não registrar a mesma venda duas vezes.

## Passo 8 — Problemas comuns

**"Não consigo entrar / login não entra"**
- Confira se o e-mail e a senha são exatamente os criados no passo 3 (cuidado com letra maiúscula e espaço no final).
- No Supabase, em **Authentication > Users**, veja se o usuário existe e está confirmado. Se não estiver, crie de novo marcando **Auto Confirm User**.
- Se você desligou o cadastro público **antes** de criar os usuários, crie os usuários manualmente em **Authentication > Users** (isso continua funcionando mesmo com o cadastro desligado).
- Se o projeto ficou muito tempo sem uso, ele pode estar **pausado** (veja o passo 9): entre no Supabase e clique em restaurar/reativar o projeto, espere alguns minutos e tente de novo.

**"A foto não sobe"**
- Confira se você está logado (foto só sobe para quem está logado) e se a internet está funcionando.
- Foto muito pesada pode falhar: tente uma foto menor ou tire a foto de novo pelo próprio cadastro.
- Confirme que o passo 2 rodou até o fim com **Success** — é ele que cria o espaço das fotos (`product-photos`). Na dúvida, rode o `schema.sql` de novo; ele não apaga nada.

**"O painel abre mas não carrega nada / erro de configuração"**
- Provavelmente o `config.js` não foi preenchido, ou foi preenchido com valor trocado. Refaça o passo 4: `SUPABASE_URL` é o **Project URL** e `SUPABASE_ANON_KEY` é a chave **anon public** — sem aspas sobrando, sem espaço no começo/fim.
- Depois de corrigir, envie o `config.js` de novo para o GitHub (passo 5) e espere alguns minutos. No celular, feche e abra o painel de novo; se continuar igual, abra o link no Safari e recarregue a página.

**"O link do site dá 404 (página não encontrada)"**
- Espere alguns minutos depois de ligar o Pages — a primeira publicação demora um pouco.
- Confira em **Settings > Pages** se está **Deploy from a branch**, branch **main**, pasta **/ (root)**, e se você clicou em **Save**.
- Confira se o `index.html` está na raiz do repositório (na primeira tela dele, não dentro de uma pasta) e com esse nome exato, tudo minúsculo.
- Confira se o link que você abriu é o que aparece em **Settings > Pages**, sem erro de digitação.

## Passo 9 — Segurança e custos

**Custos:** do jeito que está montado, é tudo grátis — GitHub Pages (site) e Supabase Free (banco, login e fotos). Os limites atuais do plano grátis do Supabase são folgados para uma loja pequena (cerca de 500 MB de banco de dados e 1 GB para fotos), mas podem mudar com o tempo; confira em [supabase.com/pricing](https://supabase.com/pricing) se um dia a loja crescer muito. Para economizar espaço de foto, evite subir a mesma foto várias vezes e apague fotos de peças que saíram de linha.

**Atenção ao projeto pausado:** no plano grátis, se o projeto ficar cerca de **uma semana sem nenhum uso**, o Supabase pausa ele e o painel para de funcionar até você entrar no Supabase e reativar (é grátis, só clicar em restaurar e esperar). Usando o painel no dia a dia, isso não acontece.

**Segurança — o essencial:**

- Só você e seu sócio têm login, e o cadastro público fica **desligado** (passo 3). Não crie usuário para mais ninguém sem pensar bem: quem tem login vê e mexe em **tudo**, inclusive lucro e fiado.
- Senhas fortes e diferentes para: conta do Supabase, conta do GitHub e os logins do painel. Guarde a senha do banco (passo 1) em lugar seguro.
- A chave **anon public** pode ficar no site (passo 4). A chave **service_role** nunca vai para o site, para o GitHub nem para conversa com ninguém.
- As **fotos das peças são públicas para quem tiver o link direto** delas. Foto de roupa, tudo bem; nunca suba foto de documento, comprovante com dados pessoais ou algo parecido para o cadastro de peça.
- O repositório do GitHub é público: qualquer pessoa pode ver os arquivos do site. Por isso, nada de senha, backup ou dado da loja dentro dele.
- **Backup automático do painel:** o plano grátis do Supabase não faz backup do banco, por isso o próprio painel guarda cópias automáticas num bucket privado (`backups`, criado pelo `schema.sql`), mantendo as últimas 50. Mesmo assim, exporte o JSON de vez em quando (passo 7) e guarde fora do GitHub: é a sua cópia fora da nuvem, caso a conta do Supabase um dia tenha problema.

---

Pronto. Com os passos 1 a 6 feitos uma única vez, o uso é só abrir o ícone na tela de início do iPhone e lançar as vendas.
