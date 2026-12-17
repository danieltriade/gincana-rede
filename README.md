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
- **Ainda sem retransmissor (TURN):** em algumas redes (4G, Wi-Fi de empresa) a conexão direta não abre. O TURN entra com o servidor de salas próprio.
- **Sinalização provisória:** para os navegadores se acharem, a sala usa corretores MQTT públicos e gratuitos (HiveMQ e EMQX). Só passam por eles os dados para abrir a conexão; o jogo vai direto entre os PCs. Será trocado pelo servidor de salas próprio.

## Teste de rede simulada

Acrescente ao link `&atraso=75&variacao=20&perda=5` (ms de atraso, ms de variação e % de perda, aplicados no que este PC envia). Exemplo: `?atraso=75&variacao=20&perda=5&f3`.

## Para desenvolvedores

```bash
npm ci
npm run dev          # servidor local
npm run build        # tipos + build em dist/
npm run trava        # procura credenciais no código e no site
node testes/t_rede.mjs http://127.0.0.1:8090/                       # dois Chrome sem tela
node testes/t_rede.mjs http://127.0.0.1:8090/ "atraso=75&variacao=20&perda=5"
```

- `public/dados/mudanca.json`: todos os valores de design (pesos, força da mão, relógio, taxas de rede).
- `src/rede/`: sinalização, conexão WebRTC, formato binário das mensagens.
- `src/jogo/`: mundo físico, personagem, desenho, orquestração anfitrião/convidado.
- **Nenhuma credencial no repositório.** O CI roda a trava de credenciais na fonte e no site publicado e falha se achar senha, chave ou token.

Licenças de terceiros em [LICENCAS.md](LICENCAS.md).
