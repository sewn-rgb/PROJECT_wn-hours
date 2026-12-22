# WN Hours — Senior - Controle Diário de Horas

Userscript para Tampermonkey que registra os apontamentos de horas feitos no Zendesk (modal **"Apontamento de horas" → Enviar tempo**) e mostra um painel com o controle do dia, relatórios e exportação.

## Instalação (em qualquer máquina)

1. Instale a extensão **Tampermonkey** no navegador (Edge ou Chrome).
2. No Edge/Chrome com Manifest V3, ative **"Permitir scripts de usuário"** nos detalhes da extensão Tampermonkey.
3. Abra o link abaixo e clique em **Instalar**:

   **https://raw.githubusercontent.com/sewn-rgb/PROJECT_wn-hours/main/senior-controle-horas.user.js**

4. Recarregue o Zendesk (F5). O ícone de relógio aparece na barra lateral esquerda.

> Se já existir uma versão instalada manualmente (colada no editor), remova-a antes e instale pelo link acima. Só a versão instalada pelo link recebe atualizações automáticas.

## Atualização automática

O cabeçalho do script aponta para este repositório (`@updateURL` / `@downloadURL`). O Tampermonkey compara a `@version` publicada aqui com a instalada e atualiza sozinho quando ela for maior.

- **Botão no painel:** o ícone ⟳ no cabeçalho do Controle de Horas consulta a versão publicada aqui. Se houver uma mais nova, aparece **Atualizar agora**, que abre a tela do Tampermonkey; é só clicar em **Atualizar** e recarregar o Zendesk. O painel também verifica sozinho a cada 6 horas e marca o ícone com um ponto laranja quando há versão nova.
- Intervalo de verificação do próprio Tampermonkey: **Configurações** → Modo de configuração **Avançado** → **Atualizações de userscripts**.
- Forçar agora: painel do Tampermonkey → **Verificar atualizações de userscripts**.
- O GitHub pode levar alguns minutos para servir o arquivo novo após o push.

### Publicando uma nova versão

1. Altere o código em `senior-controle-horas.user.js`.
2. **Aumente o número em `// @version`** (ex.: `5.0.2` → `5.0.3`). Sem isso, nenhuma máquina atualiza.
3. Faça o merge na branch `main`.

## Funcionalidades

- Captura automática do tempo enviado no modal do Zendesk, com número, assunto e cliente do ticket.
- Painel **Controle de Horas**: total do dia, progresso da meta diária, total da semana e histórico agrupado por ticket.
- **Relatório** por dia, semana ou mês, com calendário, remoção de apontamentos e exportação CSV.
- **Pesquisa de ticket** no relatório: total de horas apontadas para um ticket em todo o histórico, com a lista de apontamentos.
- **Modo Zendesk**: relatório analítico com gráficos interativos, filtros por período, cliente e ticket, e opção de salvar em PDF.
- Aviso quando a **meta diária** é atingida.
- **Backup e restauração** dos apontamentos em arquivo `.json`.


<img width="1321" height="896" alt="image" src="https://github.com/user-attachments/assets/642262a8-8592-468b-8416-5431b7c15b1f" />


## Dados

Os apontamentos ficam salvos **no armazenamento do Tampermonkey de cada navegador**. As atualizações do script não apagam esses dados, mas eles **não** são sincronizados entre máquinas. Para levar o histórico para outra máquina, use **Backup** no painel e **Restaurar** na outra.

## Configurações.

No início do script:

| Constante | Padrão | Descrição |
|---|---|---|
| `META_DIARIA_HORAS` | `8` | Meta do dia em horas (`7.5` = 7h30, `0` desliga o aviso). |
| `META_AVISO_SEGUNDOS` | `15` | Tempo que o aviso de meta fica na tela. |
| `BACKUP_LEMBRETE_DIAS` | `7` | Dias sem backup até exibir o lembrete (`0` desliga). |
| `UPDATE_INTERVALO_HORAS` | `6` | Intervalo da verificação automática de versão nova no painel (`0` = só pelo botão). |

> Alterações feitas direto no editor do Tampermonkey são substituídas na próxima atualização automática. Para mudar esses valores para todos, altere-os aqui no repositório.
