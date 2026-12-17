# Gincana de auditório - protótipo de rede

Protótipo da prova **Mudança no Palco**: de 2 a 4 jogadores, cada um no navegador do próprio PC, levam um sofá, uma geladeira e um abajur frágil por uma porta estreita até a marca amarela no palco. O visual é provisório (caixas cinza): o que se testa aqui é a **rede com física**.

**Jogar:** https://danieltriade.github.io/gincana-rede/

## Como testar com um amigo

1. Abra o link no Chrome, Edge ou Firefox do PC, escreva seu nome e clique em **Criar sala**.
2. Clique em **Copiar link** e mande para o amigo. Ele abre o link e clica em **Entrar**.
3. Clique na tela para controlar o boneco. **F3** abre o painel de rede.

| Tecla | Ação |
|---|---|
| W A S D | andar |
| Shift | correr |
| Espaço | pular |
| Mouse | olhar (para cima ou para baixo também sobe ou baixa a mão) |
| Segurar botão esquerdo | agarrar o que está na mira |
| Botão direito (segurando algo) | arremessar (segure para carregar a força) |
| R | reiniciar a prova |
| F3 | painel de rede |

Sofá e geladeira são pesados: um sozinho só arrasta ou levanta uma ponta; os dois juntos levantam.

## Como funciona a rede

- Quem cria a sala é o **anfitrião**: o PC dele roda a física de verdade (Rapier) e manda a posição de tudo 20 vezes por segundo.
- Cada jogador anda no próprio PC, sem esperar a rede, e manda a posição dele 30 vezes por segundo.
- Os convidados desenham os objetos 100 ms atrasados, interpolando, para o movimento ficar liso mesmo com pacote perdido.
- **Quem segura um objeto sozinho passa a simulá-lo no próprio PC** (não sente atraso). Quando dois seguram o mesmo objeto, o anfitrião volta a simular.
- Conexão direta entre os navegadores (WebRTC), com STUN público e gratuito (Cloudflare e Google).
- **Servidor de salas próprio** (pasta `worker/`, Cloudflare Worker + Durable Object): faz a sinalização e serve de **relay de reserva**. Se a conexão direta não abrir em 8 s, as mensagens do jogo passam pelo WebSocket da sala. É mais lento que TURN (TCP), mas não exige conta nova nem cartão.
- **Retransmissor TURN trocável:** o Worker devolve a lista de servidores em `/ice`, conforme `TURN_PROVEDOR` (`nenhum`, `cloudflare` ou `metered`). As chaves ficam nos segredos do Worker, nunca no código.
- **Enquanto o servidor de salas não está publicado**, o link usa corretores MQTT públicos e gratuitos (HiveMQ e EMQX) só para os navegadores se acharem, e não há relay: em algumas redes (4G, Wi-Fi de empresa) a conexão direta não abre.

## Teste de rede simulada

Acrescente ao link `&atraso=75&variacao=20&perda=5` (ms de atraso, ms de variação e % de perda, aplicados no que este PC envia). Exemplo: `?atraso=75&variacao=20&perda=5&f3`.

Outros parâmetros de teste: `relay=1` (pula a conexão direta e usa o relay), `turn=forcar` (só aceita conexão por TURN; sem TURN configurado, cai para o relay), `salas=mqtt` (usa a sinalização antiga). O painel F3 mostra o tipo de conexão e o provedor de TURN.

## Para desenvolvedores

```bash
npm ci
npm run dev          # servidor local
npm run build        # tipos + build em dist/
npm run trava        # procura credenciais no código e no site
node testes/t_rede.mjs http://127.0.0.1:8090/                       # dois Chrome sem tela
node testes/t_rede.mjs http://127.0.0.1:8090/ "atraso=75&variacao=20&perda=5"
node testes/t_conecta.mjs http://127.0.0.1:8090/ 8                   # repete só a conexão
cd worker && npm ci && npm run dev   # servidor de salas local em 127.0.0.1:8787
VITE_SALAS_URL=http://127.0.0.1:8787 npm run build                     # site usando o servidor local
```

Publicar o servidor de salas: Actions > salas > Run workflow (precisa dos GitHub Secrets `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`). Depois, criar a variável de repositório `SALAS_URL` com o endereço do Worker e rodar o workflow publicar.

- `public/dados/mudanca.json`: todos os valores de design (pesos, força da mão, relógio, taxas de rede).
- `src/rede/`: sinalização (MQTT ou servidor de salas), conexão WebRTC, relay de reserva, formato binário das mensagens.
- `worker/`: servidor de salas (sinalização, relay e `/ice` com TURN trocável).
- `src/jogo/`: mundo físico, personagem, desenho, orquestração anfitrião/convidado.
- **Nenhuma credencial no repositório.** O CI roda a trava de credenciais na fonte e no site publicado e falha se achar senha, chave ou token.

Licenças de terceiros em [LICENCAS.md](LICENCAS.md).
