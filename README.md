# Kupora — bot de afiliados para Telegram

Kupora é um bot individual no Telegram que recebe o link de um produto, identifica a loja, consulta a API oficial e devolve o link de afiliado confirmado. Esta é a **V1**: o foco é a conversão individual de links. Busca automática, canal de ofertas, cupons, agendamento e publicação automática ficam para a V2 e **não estão ativos**.

O projeto roda **somente como bot no Telegram**: o processo inicia o worker do Telegram e um endpoint HTTP mínimo de health check (`/healthz`). Não há painel web de administração. Toda a configuração é feita por variáveis de ambiente e os comandos administrativos ficam no próprio Telegram.

## Como rodar localmente

Requisitos: Bun 1.4.2 ou superior. O projeto usa os pacotes npm `@afilimax/mercado-livre-provider` (0.2.1, licença MIT) e `@afilimax/core` para o Mercado Livre Afiliados.

```bash
cp .env.example .env   # preencha as variáveis; nunca versione o .env
bun install
bun run start          # inicia o bot e o health check (http://127.0.0.1:8787/healthz com .env de exemplo)
bun test               # testes unitários (não fazem chamadas externas)
bun run build:check    # verificação de build de src/main.ts
```

Variáveis mínimas para o bot funcionar:

| Variável | Para que serve |
| --- | --- |
| `KUPORA_MASTER_KEY` | Chave base64/base64url de 32 bytes usada para cifrar os segredos no SQLite. Obrigatória. |
| `TELEGRAM_BOT_TOKEN` | Token do bot gerado no @BotFather. Sem ele o bot fica `not_configured`. |
| `TELEGRAM_BOT_USERNAME` | Username esperado do bot. Padrão: `kupora_bot`. |
| `SHOPEE_APP_ID`, `SHOPEE_APP_SECRET` | Credenciais da API oficial do Shopee Afiliados. |
| `ADMIN_TELEGRAM_IDS` | IDs numéricos do Telegram autorizados aos comandos administrativos. Separe por vírgula. Para obter o seu, envie `/id` ao bot. |
| `ML_AFFILIATE_TAG` | Tag da sua conta no Mercado Livre Afiliados. Opcional; sem ela o Mercado Livre fica aguardando configuração. |
| `ML_AFFILIATE_COOKIES_JSON` | Lista JSON dos cookies da sua sessão do Mercado Livre Afiliados (segredo). Configuração opcional; nunca versionar. |

Outras variáveis opcionais (`ML_*`, `AMAZON_*`, `MAGALU_AFFILIATE_ID`) seguem o catálogo de integrações e podem ser adicionadas depois. `HOST` e `PORT` controlam o health check (no Render: `0.0.0.0` e `10000`; localmente: `127.0.0.1` e `8787`). `DATA_DIR` aponta o SQLite (padrão `./data`).

Para obter seu ID de administrador, envie `/id` para o `@kupora_bot` e copie o número retornado. Depois coloque esse número em `ADMIN_TELEGRAM_IDS` e reinicie/reimplante o serviço.

## Como publicar no Render

O repositório já contém `render.yaml` e `.bun-version` (`1.4.2`). O deploy usa runtime nativo com Bun e um Web Service gratuito.

1. Acesse [dashboard.render.com](https://dashboard.render.com) e entre com sua conta do GitHub (`olicinal99-ux`).
2. Clique em **New → Blueprint**.
3. Selecione o repositório **`olicinal99-ux/kupora`**.
4. Confirme o Blueprint. O Render vai pedir os segredos marcados como `sync: false`:
   - `TELEGRAM_BOT_TOKEN`: token do @BotFather.
   - `SHOPEE_APP_ID`: AppID do Shopee Afiliados.
   - `SHOPEE_APP_SECRET`: App Secret do Shopee Afiliados.
   - `KUPORA_MASTER_KEY` é gerada automaticamente pelo Render (256 bits em base64).
5. Clique em **Apply / Deploy**. O build roda `bun install` e o start roda `bun run start`.
6. Abra `https://<seu-servico>.onrender.com/healthz`. A resposta deve mostrar `"ok": true`, `"mode": "telegram-bot"` e o estado do bot (`running`, `not_configured`, etc.).
7. Depois de obter seu ID com `/id` no Telegram, adicione `ADMIN_TELEGRAM_IDS` em **Environment** no painel do Render e salve/reimplante.
8. Envie `/start` e depois um link de produto para o `@kupora_bot`.

### Importante sobre o plano gratuito do Render

- **Spindown:** um Web Service gratuito é suspenso após 15 minutos sem tráfego HTTP de entrada. Com o bot em polling, isso para as respostas do Telegram (o polling é tráfego de saída e não conta). O repositório inclui `.github/workflows/keepalive.yml`, que faz `GET` em `/health` a cada 5 minutos pelo GitHub Actions. Para maior confiabilidade, use também um monitor gratuito (cron-job.org, UptimeRobot etc.) apontando para `https://kupora-bot.onrender.com/health`. O plano pago sempre ativo também evita o spindown.
- **Armazenamento:** o disco do plano gratuito é temporário. O SQLite (`data/kupora.sqlite`) é perdido em restart, redeploy ou spindown. As credenciais vêm das variáveis de ambiente, então o bot volta configurado; histórico e estatísticas recomeçam. Para persistir o SQLite, use um plano pago com Persistent Disk montado, por exemplo, em `/var/data`, e defina `DATA_DIR=/var/data`.
- **Segredos:** nunca coloque token, App Secret ou chave mestra no Git. Configure-os apenas em **Environment** no Render ou no `.env` local (que está no `.gitignore`).

## O que funciona de verdade

| Plataforma | Situação | Observação |
| --- | --- | --- |
| **Shopee** | Conversão automática **ativa e testada** | API oficial Shopee Afiliados (GraphQL). O teste real gerou link curto com `utm_source=an_<AppID>` e `utm_medium=affiliates`. Consulta produto, preço, desconto informado, imagem e loja. Links `br.shp.ee`/`shp.ee` de compartilhamento são resolvidos antes; só `s.shopee.com.br` é tratado como link curto de afiliado. |
| **Mercado Livre** | **Conversão via Mercado Livre Afiliados (tag + cookies)** | Usa o pacote `@afilimax/mercado-livre-provider` com a sua tag e os cookies da sua sessão. Links comuns e `meli.la` são convertidos em link curto de afiliado. Se os cookies expirarem, o bot pede para renovar e nunca devolve o link original como afiliado. A sessão ao vivo depende dos cookies da sua conta; o teste automatizado usa respostas simuladas. |
| **Amazon** | **Aguardando credenciais** | Módulo escrito para a Amazon Creators API (sucessora da PA-API 5.0, descontinuada), com OAuth2 client credentials, `getItems`, validação de `detailPageURL` e `tag`. Ainda não foi testado ao vivo porque não há Client ID, Client Secret nem Partner Tag. |
| **Magalu** | **Limitado** | Não há API pública de afiliados confirmada. Links de vitrine (`magazinevoce.com.br`) e `onelink.me` são reconhecidos como já afiliados e preservados. Links comuns do site não são convertidos. |

Links já afiliados são preservados. Encurtadores conhecidos (`meli.la`, `amzn.to`, `amzn.eu`, `a.co`, `br.shp.ee`, `shp.ee`, `shope.ee`) são resolvidos com validação de cada salto contra endereços internos (SSRF). Produtos iguais dentro da janela de deduplicação (padrão: 24 h) reaproveitam o link confirmado sem nova chamada às APIs. Lojas desconhecidas não são convertidas.

### Telegram e MCP

A conexão MCP do Telegram disponível no Freebuff foi consultada: `getMe` confirmou `@kupora_bot` (ID `9122746517`). Porém, o MCP atende às ferramentas do assistente e não entrega atualizações recebidas a um servidor rodando 24 h. Por isso o worker contínuo usa diretamente a Bot API com o token do @BotFather, salvo cifrado no SQLite. **Sem esse token, o health check responde, mas o bot não responde a mensagens.**

O bot aceita links no texto ou na legenda de fotos, vídeos, documentos e álbuns. A mídia nunca é baixada nem reenviada: só o texto é lido e a resposta é só texto. A resposta não copia a mensagem original: mostra os dados confirmados pela loja (título, preço, desconto e loja) e o link pronto.

Comandos de usuário: `/start`, `/ajuda`, `/historico`, `/estatisticas`, `/limparhistorico`, `/marketplaces`, `/cancelar`, `/sobre`, `/suporte`, `/id`. O histórico e as estatísticas mostram somente os dados do próprio usuário; `/limparhistorico confirmar` apaga o histórico dele.
Comandos administrativos (somente IDs autorizados): `/admin`, `/stats`, `/users`, `/health`, `/marketplace_status`, `/status`, `/link`, `/config`, `/pausar`, `/retomar`, `/testar`. `/oferta` e `/buscar` apenas informam que o recurso é da V2; nada é publicado.

## Mercado Livre Afiliados (tag + cookies)

A conversão de links do Mercado Livre usa o programa **Mercado Livre Afiliados**, com a sua tag e os cookies da sua própria conta. O serviço fica isolado em `src/marketplaces/mercado-livre-affiliate.ts`; se a integração for desativada ou ficar sem credenciais, Shopee, Amazon e Magalu continuam funcionando. O OAuth do Mercado Livre (seção abaixo) continua separado e serve só para vendedor.

### O que o pacote faz e quais são as limitações

- O pacote `@afilimax/mercado-livre-provider` 0.2.1 (MIT) usa a API interna do Link Builder de Afiliados com os cookies da sessão, busca o token CSRF na página do produto e retorna o campo `short_url`.
- Ele **não** usa navegador e **não** tem API pública oficial do Mercado Livre. Se o Mercado Livre mudar a API interna ou o formato da página, a geração pode parar.
- Links `meli.la` são expandidos pelo Kupora com validação de cada salto contra endereços internos (SSRF) antes de chamar o provider.
- O retorno é validado: só é aceito link `https` do Mercado Livre/meli.la, diferente do link original. Qualquer falha ou sessão expirada nunca devolve o link original como se fosse afiliado.
- O provider retorna só o link curto; por isso o Mercado Livre não mostra título e preço na resposta do bot.
- Limites: 1 chamada a cada 1 s ao Mercado Livre Afiliados (fila por provedor) e o limite de links por usuário por hora do Kupora.
- O login, CAPTCHA ou proteções anti-bot não são contornados. Só use cookies da sua própria conta.

### Como obter a tag e os cookies

1. Entre no [Mercado Livre Afiliados](https://www.mercadolivre.com.br/afiliados) com a sua conta participante e confirme que o Link Builder está liberado.
2. Copie a **tag de afiliado** mostrada no painel/Link Builder.
3. Ainda logado no Mercado Livre, abra o Link Builder no navegador.
4. Exporte os cookies do domínio `mercadolivre.com.br` em JSON com uma extensão de navegador (por exemplo, Cookie-Editor → Export → JSON). O formato aceito é uma lista como `[{"name":"ssid","value":"..."}]`.
5. Trate esse JSON como senha: ele dá acesso à sua sessão. Não envie os cookies por chat, e-mail ou pelo Freebuff; não salve no repositório.

### Onde cadastrar no Render

1. Abra [dashboard.render.com](https://dashboard.render.com) → serviço **kupora-bot** → **Environment**.
2. Clique em **Add Environment Variable**.
3. Crie `ML_AFFILIATE_TAG` com a sua tag.
4. Crie `ML_AFFILIATE_COOKIES_JSON` e cole o JSON exportado dos cookies.
5. Se ainda não configurou, crie `ADMIN_TELEGRAM_IDS` com o número que o comando `/id` do bot retornou.
6. Salve. O Render reimplanta o serviço com as variáveis novas.

Os cookies ficam cifrados no SQLite e nunca aparecem em logs, mensagens do Telegram, respostas do bot ou endpoints de status. Quando a sessão expirar, o bot responde pedindo para renovar os cookies; gere uma exportação nova e atualize `ML_AFFILIATE_COOKIES_JSON` no Render.

No plano gratuito do Render, o disco é temporário, mas as variáveis de ambiente continuam valendo após restart/redeploy.

## OAuth 2.0 do Mercado Livre

O servidor HTTP do Kupora expõe o fluxo OAuth 2.0 (Authorization Code) do Mercado Livre:

- `GET /auth/mercadolivre` — inicia a autorização. Exige o token administrativo.
- `GET /auth/mercadolivre/callback` — recebe `code` e `state`, valida o state, troca o código pelos tokens e salva os tokens cifrados no SQLite.
- `GET /auth/mercadolivre/status` — informa se a conta está conectada. Exige o token administrativo. Não mostra tokens.
- `GET /health` — health check público sem informações sensíveis. O `/healthz` continua existindo para o Render.

Variáveis necessárias no Render: `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI` (`https://kupora-bot.onrender.com/auth/mercadolivre/callback`), `KUPORA_ADMIN_TOKEN` (token secreto para proteger as rotas administrativas) e, opcionalmente, `ML_ACCESS_TOKEN` e `ML_REFRESH_TOKEN` como carga inicial quando ainda não há tokens salvos. O `state` OAuth é aleatório, de uso único, expira em 10 minutos e fica salvo no SQLite. O access token é renovado automaticamente com o refresh token antes de expirar; o novo refresh token retornado pela API substitui o anterior.

Para iniciar a autorização, use o header `x-admin-token` ou `Authorization: Bearer <token>` (ou o parâmetro `token` na URL):

```bash
curl -i -H "x-admin-token: SEU_KUPORA_ADMIN_TOKEN" https://kupora-bot.onrender.com/auth/mercadolivre
```

Abra a URL de redirecionamento retornada no navegador, faça login no Mercado Livre e autorize o aplicativo. Depois confira o status:

```bash
curl -H "x-admin-token: SEU_KUPORA_ADMIN_TOKEN" https://kupora-bot.onrender.com/auth/mercadolivre/status
```

No plano gratuito do Render o disco é temporário: para manter os tokens após restart/redeploy, use disco pago com `DATA_DIR=/var/data` ou defina `ML_REFRESH_TOKEN` novamente após uma nova autorização.

## Arquitetura

```
src/
  main.ts                    Entrada única: bot do Telegram + health check + rotas OAuth
  config.ts, db.ts, vault.ts, http.ts, logger.ts, format.ts, urls.ts
  integrations/catalog.ts    Definição dos campos e limites de cada integração
  services/
    integrations.ts          Cofre cifrado, seed/sync por ambiente, validação e testes de conexão
    mercado-livre-oauth.ts   Fluxo OAuth 2.0 do Mercado Livre, tokens cifrados e renovação automática
    converter.ts             Fluxo principal: detectar, resolver, validar, deduplicar, registrar
    stats.ts                 Histórico, estatísticas e visão geral
    users.ts                 Usuários do Telegram e bloqueios
  marketplaces/
    shopee.ts                API oficial, assinatura SHA256, produto e link curto
    amazon.ts                Creators API (OAuth2 + getItems)
    mercado-livre.ts         Teste MCP Celx (gestão de vendas)
    mercado-livre-affiliate.ts  Conversor de links do Mercado Livre Afiliados (tag + cookies)
    magalu.ts                Limitação explícita
  telegram/
    api.ts                   Cliente da Bot API
    bot.ts                   Polling contínuo, comandos, respostas e limites
tests/                       Testes unitários
render.yaml                  Blueprint do Render (Web Service gratuito, runtime Bun)
.bun-version                 Versão do Bun usada pelo Render e pelo desenvolvimento
```

Banco: SQLite (`bun:sqlite`) em `data/kupora.sqlite`, com tabelas para conversões, usuários, integrações, configurações e logs. Segredos são cifrados com AES-256-GCM. O modo bot-only sincroniza as credenciais a partir das variáveis de ambiente a cada início. Logs removem padrões de token, assinatura e credencial.

## Limitações conhecidas da V1

- Cliques e vendas não são exibidos: não há relatório de conversões integrado. Não confunda cliques com vendas.
- A busca por palavra-chave da Shopee tem limite próprio; o teste de conexão usa consulta direta por IDs para evitar esse limite.
- Amazon e Magalu não têm conversão automática ao vivo validadas (Amazon sem credenciais; Magalu sem API pública).
- Não há publicação em canais, geração de textos promocionais por IA, agendamento nem painel de ofertas nesta versão.
- No plano gratuito do Render, o serviço precisa de um monitor externo para não hibernar e o histórico SQLite é temporário.
