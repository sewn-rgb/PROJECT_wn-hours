// ==UserScript==
// @name         Senior - Controle Diário de Horas
// @namespace    WN-Senior
// @version      5.2.0
// @description  Controle diário de apontamentos Zendesk: captura do "Enviar tempo" em qualquer frame, fechamento automático e ticket automático.
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// @homepageURL  https://github.com/sewn-rgb/PROJECT_wn-hours
// @updateURL    https://raw.githubusercontent.com/sewn-rgb/PROJECT_wn-hours/main/senior-controle-horas.user.js
// @downloadURL  https://raw.githubusercontent.com/sewn-rgb/PROJECT_wn-hours/main/senior-controle-horas.user.js
// ==/UserScript==

(function () {
    'use strict';

    // =========================================================
    // CONFIGURAÇÃO
    // =========================================================

    const STORAGE_KEY = 'senior_horas_apontadas_v3'; // mantém os dados da versão anterior
    const TICKET_KEY = 'wn_senior_ticket_atual';
    const PENDENTE_KEY = 'wn_senior_modal_pendente';
    const ROOT_ID = 'wn-hours-root';
    const FLAG = '__WN_HORAS_V410__';
    const TZ = 'America/Sao_Paulo';

    const DEBUG = true; // logs no console (F12)
    const REGISTRAR_FECHAMENTO_AUTOMATICO = false; // o app informa "Nenhum tempo enviado" quando o modal fecha sozinho
    const INTERVALO_MONITOR_MS = 400;
    const MODAL_ORFAO_MS = 2500; // frame do modal sumiu sem finalizar

    // ---- Meta diária (aviso, não bloqueia nada) ----
    const META_DIARIA_HORAS = 8; // horas apontadas no dia para exibir o aviso (ex.: 8, 7.5, 6)
    const META_AVISO_SEGUNDOS = 15; // tempo que o aviso fica na tela antes de sumir sozinho
    const META_KEY = 'wn_senior_meta_notificada';

    // ---- Backup ----
    const BACKUP_KEY = 'wn_senior_ultimo_backup';
    const BACKUP_LEMBRETE_DIAS = 7; // lembra de fazer backup depois de X dias (0 = nunca lembrar)

    // ---- Botão "Zerar dia" ----
    const PERMITIR_ZERAR_DIA = false; // false = botão desabilitado (apague apontamentos pelo × no relatório)

    // ---- Dados do ticket (assunto / cliente) lidos da tela ----
    const INFO_KEY = 'wn_senior_ticket_info';

    // ---- Atualização pelo GitHub ----
    const URL_SCRIPT = 'https://raw.githubusercontent.com/sewn-rgb/PROJECT_wn-hours/main/senior-controle-horas.user.js';
    const UPDATE_KEY = 'wn_senior_ultima_verificacao';
    const UPDATE_INTERVALO_HORAS = 6; // verificação automática em segundo plano (0 = só pelo botão)

    const RE_TEMPO = /^\d{1,3}:[0-5]\d:[0-5]\d$/;

    if (window[FLAG]) return;
    window[FLAG] = true;

    const isTop = window.top === window.self;
    const ehZendesk = /(^|\.)zendesk\.com$/i.test(location.hostname);

    const log = (...a) => { if (DEBUG) console.log('[WN Horas]', ...a); };

    // =========================================================
    // DATA / TIME
    // =========================================================

    function dataBrasilia() {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
        }).formatToParts(new Date());
        const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
        return `${p.year}-${p.month}-${p.day}`;
    }

    function horaBrasilia() {
        return new Intl.DateTimeFormat('pt-BR', {
            timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).format(new Date());
    }

    function segundos(valor) {
        const m = String(valor || '').trim().match(/^(\d{1,3}):([0-5]\d):([0-5]\d)$/);
        if (!m) return 0;
        return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    }

    function formatar(total) {
        total = Math.max(0, Math.floor(Number(total) || 0));
        return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
            .map(n => String(n).padStart(2, '0')).join(':');
    }

    function novoId() {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    // =========================================================
    // STORAGE
    // =========================================================

    function registros() {
        try {
            const d = GM_getValue(STORAGE_KEY, { registros: [] });
            return d && Array.isArray(d.registros) ? d.registros : [];
        } catch (e) {
            console.error('[WN Horas] Erro ao ler armazenamento:', e);
            return [];
        }
    }

    function salvar(lista) {
        try {
            GM_setValue(STORAGE_KEY, { registros: lista });
            log('Dados salvos:', lista.length);
        } catch (e) {
            console.error('[WN Horas] Falha ao salvar:', e);
        }
    }

    function lerPendente() {
        try { return GM_getValue(PENDENTE_KEY, null); } catch (_) { return null; }
    }

    function gravarPendente(p) {
        try { GM_setValue(PENDENTE_KEY, p); } catch (_) {}
    }

    // =========================================================
    // TICKET
    // =========================================================

    function ticketDaURL(url) {
        const m = String(url || '').match(/\/agent\/tickets\/(\d+)(?:\/|$|[?#])/i);
        return m ? m[1] : null;
    }

    function identificarTicketLocal() {
        try {
            const t = ticketDaURL(location.href);
            if (t) return t;
        } catch (_) {}

        try {
            const el = document.querySelector('[data-test-id="tabs-section-nav-item-ticket"]');
            const m = String(el ? (el.innerText || el.textContent) : '').match(/Ticket\s*#?\s*(\d+)/i);
            if (m) return m[1];
        } catch (_) {}

        return null;
    }

    function identificarTicket() {
        const local = identificarTicketLocal();
        if (local) return local;

        // Ticket compartilhado pela janela principal do Zendesk
        try {
            const c = GM_getValue(TICKET_KEY, null);
            if (c) return String(c);
        } catch (_) {}

        try {
            const t = ticketDaURL(window.top.location.href);
            if (t) return t;
        } catch (_) {}

        return null;
    }

    // ---------- Assunto e cliente do ticket (lidos da tela, só na janela principal) ----------

    function limparTexto(v) {
        return String(v || '').replace(/\s+/g, ' ').trim();
    }

    // O Zendesk mantém na página o HTML de TODAS as abas de ticket abertas
    // (as inativas ficam escondidas). Por isso a leitura parte do título que
    // está realmente visível na tela e só procura os outros campos dentro da
    // mesma área desse ticket.

    function visivel2(el) {
        if (!el || !el.getClientRects().length) return false;
        if (typeof el.checkVisibility === 'function' &&
            !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        if (el.closest('[aria-hidden="true"],[hidden],[inert]')) return false;
        const st = getComputedStyle(el);
        return st.visibility !== 'hidden' && st.display !== 'none';
    }

    // Visível E dentro da área da janela (descarta abas escondidas fora da tela)
    function naTela(el) {
        if (!visivel2(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 &&
            r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
    }

    function valorDe(el) {
        if (!el) return '';
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return limparTexto(el.value);
        return limparTexto(el.innerText || el.textContent);
    }

    const SEL_ASSUNTO = [
        '[data-test-id="omni-header-subject"]',
        '[data-test-id="ticket-pane-subject"]',
        'input[name="subject"]'
    ].join(',');

    function textoRotulo(el) {
        return limparTexto(el.innerText || el.textContent).replace(/\*$/, '').trim().toLowerCase();
    }

    // Valor do campo cujo rótulo é "rotulo", procurando só dentro de "area"
    function campoPorRotulo(area, rotulo) {
        const alvo = rotulo.toLowerCase();
        const rotulos = [...area.querySelectorAll('label,[data-garden-id="forms.input_label"],[data-garden-id="dropdowns.label"]')]
            .filter(el => textoRotulo(el) === alvo);

        for (const lb of rotulos) {
            let campo = lb.htmlFor ? document.getElementById(lb.htmlFor) : null;
            let caixa = lb.parentElement;
            for (let i = 0; i < 4 && caixa && !campo; i++) {
                campo = caixa.querySelector('input:not([type="hidden"]),textarea,[role="combobox"],[data-garden-id*="select"]');
                caixa = caixa.parentElement;
            }
            const v = valorDe(campo);
            if (v) return v;
        }
        return '';
    }

    // Sobe a partir de "el" até achar o ancestral que contém "seletorOuFn"
    function subirAte(el, teste, limite = 30) {
        let no = el;
        for (let i = 0; no && i < limite; i++) {
            if (teste(no)) return no;
            no = no.parentElement;
        }
        return null;
    }

    function lerInfoTicketDaTela(ticket) {
        // 1) assunto: só o título visível na tela
        const elAssunto = [...document.querySelectorAll(SEL_ASSUNTO)].find(naTela) || null;
        const assunto = valorDe(elAssunto);

        // 2) aba de navegação do ticket atual: [Organização] [Solicitante] [Tipo #numero]
        const abas = [...document.querySelectorAll('[data-test-id="tabs-section-nav-item-ticket"]')]
            .filter(el => limparTexto(el.innerText || el.textContent).includes(String(ticket)));
        const abaTicket = abas.find(naTela) || abas.find(visivel2) || null;

        let organizacao = '';
        if (abaTicket) {
            const barra = abaTicket.parentElement;
            const orgDireta = barra && barra.querySelector('[data-test-id="tabs-section-nav-item-organization"]');
            if (orgDireta) {
                organizacao = valorDe(orgDireta);
            } else if (barra) {
                const irmaos = [...barra.children];
                const antes = irmaos.slice(0, irmaos.indexOf(abaTicket)).filter(visivel2);
                if (antes.length >= 2) organizacao = valorDe(antes[0]);
            }
        }

        // 3) cliente: campo "Nome do Cliente" da MESMA área do ticket
        let cliente = '';
        const ancora = elAssunto || abaTicket;
        if (ancora) {
            const area = subirAte(ancora, no =>
                [...no.querySelectorAll('label,[data-garden-id="forms.input_label"],[data-garden-id="dropdowns.label"]')]
                    .some(el => textoRotulo(el) === 'nome do cliente'));
            if (area) cliente = campoPorRotulo(area, 'Nome do Cliente');
        }

        const info = { ticket, assunto, organizacao, cliente: cliente || organizacao };
        return info;
    }

    // Dados do ticket atual (em frames, vem da janela principal pelo armazenamento)
    function lerInfoTicket(ticket) {
        try {
            const info = GM_getValue(INFO_KEY, null);
            return info && String(info.ticket) === String(ticket) ? info : null;
        } catch (_) {
            return null;
        }
    }

    if (isTop && ehZendesk) {
        let ultimoTicket = null;
        let ultimaInfo = '';
        const atualizarTicketCompartilhado = () => {
            const t = identificarTicketLocal();
            if (t && t !== ultimoTicket) {
                ultimoTicket = t;
                GM_setValue(TICKET_KEY, t); // grava só quando muda
            }
            if (t) {
                const info = lerInfoTicketDaTela(t);
                const json = JSON.stringify(info);
                if (json !== ultimaInfo) {
                    ultimaInfo = json;
                    GM_setValue(INFO_KEY, info);
                    log('Dados do ticket lidos da tela:', info);
                }
            }
        };
        atualizarTicketCompartilhado();
        setInterval(atualizarTicketCompartilhado, 1000);
        window.addEventListener('popstate', atualizarTicketCompartilhado);
        window.addEventListener('hashchange', atualizarTicketCompartilhado);
    }

    // =========================================================
    // REGISTRO (idempotente por sessão do modal)
    // =========================================================

    function registrar(sessaoId, duracao, ticket, origem, info) {
        const total = segundos(duracao);

        if (!total) {
            console.warn('[WN Horas] Duração inválida, nada registrado:', duracao);
            return false;
        }

        const lista = registros();

        if (lista.some(r => r.sessaoId === sessaoId)) {
            log('Sessão já registrada, ignorando duplicado:', sessaoId);
            return true;
        }

        const ticketFinal = ticket || identificarTicket() || 'Não identificado';
        const dados = (info && String(info.ticket) === String(ticketFinal) ? info : null) || lerInfoTicket(ticketFinal) || {};

        const registro = {
            id: novoId(),
            sessaoId,
            data: dataBrasilia(),
            hora: horaBrasilia(),
            ticket: ticketFinal,
            assunto: dados.assunto || '',
            cliente: dados.cliente || '',
            organizacao: dados.organizacao || '',
            duracao,
            segundos: total,
            origem,
            criadoEm: new Date().toISOString()
        };

        lista.push(registro);
        salvar(lista);

        console.info('[WN Horas] APONTAMENTO REGISTRADO:', registro);
        return true;
    }

    function finalizarPendente(p, motivo) {
        if (!p) return;

        if (p.decisao === 'cancelado') {
            log('Modal cancelado, nada registrado.', motivo);
        } else if (p.decisao !== 'enviado' && REGISTRAR_FECHAMENTO_AUTOMATICO && p.valor) {
            registrar(p.id, p.valor, p.ticket, 'fechamento automático', p.info);
        }

        const atual = lerPendente();
        if (atual && atual.id === p.id) gravarPendente(null);
    }

    // =========================================================
    // DETECÇÃO DO MODAL "APONTAMENTO DE HORAS" (roda em todos os frames)
    // =========================================================

    function textoDe(el) {
        if (!el) return '';
        const bruto = el.tagName === 'INPUT' ? el.value : (el.innerText || el.textContent);
        return String(bruto || '').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function ehBotaoEnviar(el) {
        return !!el && textoDe(el).includes('enviar tempo');
    }

    function ehBotaoCancelar(el) {
        if (!el || !el.getAttribute) return false;
        const t = textoDe(el);
        const aria = (el.getAttribute('aria-label') || el.getAttribute('title') || '').toLowerCase();
        const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
        return (
            t === 'cancelar' || t === '×' || t === 'x' ||
            aria.includes('fechar') || aria.includes('close') ||
            /\bclose\b/.test(cls)
        );
    }

    function visivel(el) {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    const SELETOR_BOTOES = 'button,[role="button"],input[type="button"],input[type="submit"]';

    function acharBotaoEnviar() {
        for (const b of document.querySelectorAll(SELETOR_BOTOES)) {
            if (ehBotaoEnviar(b) && visivel(b)) return b;
        }
        return null;
    }

    function campoTempoPerto(botao) {
        let no = botao;
        while (no && no !== document.documentElement) {
            if (no.querySelectorAll) {
                for (const c of no.querySelectorAll('input.modal-time,input,textarea')) {
                    if (RE_TEMPO.test(String(c.value || '').trim())) return c;
                }
            }
            no = no.parentElement;
        }
        return document.querySelector('input.modal-time');
    }

    function botaoDoEvento(event) {
        const path = event.composedPath ? event.composedPath() : [event.target];
        for (const n of path) {
            if (!(n instanceof Element)) continue;
            const b = n.closest(SELETOR_BOTOES + ',a');
            if (b) return b;
        }
        return null;
    }

    let sessao = null; // { id, ticket, valor, decisao, registrado }

    function publicarSessao() {
        if (!sessao) return;
        gravarPendente({
            id: sessao.id,
            ticket: sessao.ticket,
            info: sessao.info,
            valor: sessao.valor,
            decisao: sessao.decisao,
            visto: Date.now(),
            frame: location.href
        });
    }

    function monitorarModal() {
        const botao = acharBotaoEnviar();

        if (botao) {
            if (!sessao) {
                const ticketModal = identificarTicket();
                sessao = {
                    id: novoId(),
                    ticket: ticketModal,
                    info: lerInfoTicket(ticketModal),
                    valor: '',
                    decisao: null,
                    registrado: false
                };
                log('Modal de apontamento detectado neste frame:', location.href, 'ticket', sessao.ticket);
            }

            const campo = campoTempoPerto(botao);
            const v = campo ? String(campo.value || '').trim() : '';
            if (RE_TEMPO.test(v)) sessao.valor = v;

            publicarSessao();
            return;
        }

        if (sessao) {
            // modal fechou (enviado, cancelado ou contagem regressiva)
            const s = sessao;
            sessao = null;
            log('Modal fechado. Decisão:', s.decisao || 'nenhuma (fechou sozinho)');
            finalizarPendente({ ...s }, 'modal fechado');
        }
    }

    function tratarAcao(event) {
        const b = botaoDoEvento(event);
        if (!b) return;

        if (ehBotaoEnviar(b)) {
            if (!sessao) monitorarModal();
            if (!sessao || sessao.registrado) return;

            const campo = campoTempoPerto(b);
            const v = campo ? String(campo.value || '').trim() : '';
            const duracao = RE_TEMPO.test(v) ? v : sessao.valor;

            log(`"Enviar tempo" acionado (${event.type})`, { duracao, frame: location.href });

            if (registrar(sessao.id, duracao, sessao.ticket, 'enviar tempo', sessao.info)) {
                sessao.registrado = true;
                sessao.decisao = 'enviado';
                sessao.valor = duracao;
                publicarSessao();
            }
            return;
        }

        if (ehBotaoCancelar(b)) {
            if (sessao && !sessao.registrado) {
                sessao.decisao = 'cancelado';
                publicarSessao();
                log('Cancelamento detectado no frame do modal.');
                return;
            }

            // X do modal pode estar em outro frame (ex.: moldura do Zendesk)
            const p = lerPendente();
            if (p && !p.decisao && Date.now() - p.visto < MODAL_ORFAO_MS) {
                p.decisao = 'cancelado';
                gravarPendente(p);
                log('Cancelamento detectado fora do frame do modal.');
            }
        }
    }

    // pointerdown/mousedown pegam o clique antes do modal sumir; click fica de reserva
    ['pointerdown', 'mousedown', 'click'].forEach(tipo =>
        window.addEventListener(tipo, tratarAcao, true)
    );

    window.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !sessao || sessao.registrado) return;
        const alvo = event.target;
        if (!(alvo instanceof Element)) return;
        if (ehBotaoEnviar(alvo.closest(SELETOR_BOTOES)) || alvo.matches('input')) {
            tratarAcao({ type: 'keydown', target: acharBotaoEnviar() || alvo, composedPath: null });
        }
    }, true);

    setInterval(monitorarModal, INTERVALO_MONITOR_MS);

    // =========================================================
    // FRAMES: só capturam, não desenham painel
    // =========================================================

    if (!isTop) {
        log('Capturador ativo em frame:', location.href);
        return;
    }

    if (!ehZendesk) return; // painel só no Zendesk

    // A janela principal finaliza modais cujo frame foi destruído antes de finalizar
    setInterval(() => {
        const p = lerPendente();
        if (p && Date.now() - p.visto > MODAL_ORFAO_MS) {
            log('Finalizando modal órfão:', p);
            finalizarPendente(p, 'frame do modal encerrado');
        }
    }, 1000);

    // =========================================================
    // PAINEL
    // =========================================================

    const CSS = `
    #${ROOT_ID}{position:fixed;left:8px;top:365px;z-index:2147483647;font-family:Arial,Helvetica,sans-serif;color:#aebdca}
    #${ROOT_ID} .wn-trigger{width:40px;height:40px;display:flex;align-items:center;justify-content:center;background:transparent;color:#68737d;border:none;border-radius:6px;cursor:pointer;padding:0;transition:background-color .15s ease,color .15s ease}
    #${ROOT_ID} .wn-trigger:hover{background:rgba(47,57,65,.08);color:#2f3941}
    #${ROOT_ID} .wn-trigger:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(31,115,183,.35)}
    #${ROOT_ID} .wn-trigger.ativo{background:rgba(18,163,127,.14);color:#0c7a5f}
    #${ROOT_ID} .wn-trigger svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:1.8}
    #${ROOT_ID} .wn-tip{position:absolute;left:48px;top:50%;transform:translateY(-50%);background:#2f3941;color:#fff;font-size:13px;line-height:18px;padding:5px 10px;border-radius:4px;white-space:nowrap;pointer-events:none;opacity:0;visibility:hidden;transition:opacity .12s ease;box-shadow:0 4px 12px rgba(4,68,77,.15)}
    #${ROOT_ID} .wn-tip::before{content:"";position:absolute;left:-4px;top:50%;width:8px;height:8px;background:#2f3941;transform:translateY(-50%) rotate(45deg)}
    #${ROOT_ID} .wn-trigger:hover + .wn-tip,#${ROOT_ID} .wn-trigger:focus-visible + .wn-tip{opacity:1;visibility:visible}
    #${ROOT_ID} .wn-trigger.ativo + .wn-tip{display:none}
    #${ROOT_ID} .wn-panel{display:none;position:absolute;left:44px;top:-8px;width:260px;max-height:min(560px,calc(100vh - 380px));overflow:auto;background:radial-gradient(140% 70% at 0% 100%,#0b3a2d 0%,#061611 50%,#040d0a 100%);border:1px solid #173d31;border-radius:9px;box-shadow:0 10px 30px rgba(0,0,0,.6),0 0 0 1px rgba(61,220,151,.06);color:#e3f1eb;box-sizing:border-box}
    #${ROOT_ID} .wn-panel.aberto{display:block}
    #${ROOT_ID} .wn-header{display:flex;align-items:center;justify-content:space-between;background:linear-gradient(90deg,#0c6b53 0%,#0a3d30 60%,#06191a 100%);border-bottom:1px solid #1d5c48;padding:9px 11px;font-size:12px;font-weight:bold;color:white;position:sticky;top:0;z-index:1}
    #${ROOT_ID} .wn-header-title{display:flex;align-items:center;gap:7px}
    #${ROOT_ID} .wn-header svg{width:15px;height:15px;stroke:currentColor;fill:none;stroke-width:2}
    #${ROOT_ID} .wn-min{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;border-radius:4px;width:20px;height:20px;cursor:pointer}
    #${ROOT_ID} .wn-min:hover{background:rgba(255,255,255,.18)}
    #${ROOT_ID} .wn-header-acoes{display:flex;align-items:center;gap:4px}
    #${ROOT_ID} .wn-hbtn{display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;border-radius:4px;width:20px;height:20px;cursor:pointer;padding:0}
    #${ROOT_ID} .wn-hbtn:hover{background:rgba(61,220,151,.25);border-color:#3ddc97}
    #${ROOT_ID} .wn-hbtn svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2.2}
    #${ROOT_ID} .wn-progresso{margin-top:6px;background:rgba(10,31,24,.8);border:1px solid #1b4a3a;border-radius:5px;padding:7px}
    #${ROOT_ID} .wn-prog-topo{display:flex;justify-content:space-between;font-size:9px;color:#8fb3a6;margin-bottom:5px}
    #${ROOT_ID} .wn-prog-pct{color:#3ddc97;font-weight:bold}
    #${ROOT_ID} .wn-prog-trilho{height:6px;background:#10271f;border-radius:3px;overflow:hidden}
    #${ROOT_ID} .wn-prog-barra{display:block;height:100%;width:0;background:linear-gradient(90deg,#0c7a5f,#3ddc97);border-radius:3px;box-shadow:0 0 6px rgba(61,220,151,.45);transition:width .4s ease}
    #${ROOT_ID} .wn-progresso.ok .wn-prog-barra{background:linear-gradient(90deg,#12a37f,#7cf0b8)}
    #${ROOT_ID} .wn-prog-info{display:flex;justify-content:space-between;gap:6px;margin-top:5px;font-size:8.5px;color:#a9cbbf}
    #${ROOT_ID} .wn-progresso.ok .wn-prog-txt{color:#3ddc97;font-weight:bold}
    #${ROOT_ID} .wn-semana{color:#8fb3a6;white-space:nowrap}
    #${ROOT_ID} .wn-ticket-assunto{display:block;margin-top:3px;font-size:9px;color:#a9cbbf;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #${ROOT_ID} .wn-ticket-assunto:empty{display:none}
    #${ROOT_ID} .wn-lembrete-backup{margin-top:6px;padding:6px;border-radius:4px;font-size:9px;line-height:13px;background:rgba(237,150,28,.12);border:1px solid rgba(237,150,28,.45);color:#f5c77a;cursor:pointer}
    #${ROOT_ID} .wn-lembrete-backup:hover{background:rgba(237,150,28,.2)}
    #${ROOT_ID} .wn-lembrete-backup[hidden]{display:none}
    #${ROOT_ID} .wn-hbtn{position:relative}
    #${ROOT_ID} .wn-hbtn-ponto{display:none;position:absolute;top:-3px;right:-3px;width:8px;height:8px;border-radius:50%;background:#ed961c;box-shadow:0 0 6px #ed961c}
    #${ROOT_ID} .wn-atualizacao.tem-nova .wn-hbtn-ponto{display:block}
    #${ROOT_ID} .wn-atualizacao.girando svg{animation:wn-girar .8s linear infinite}
    @keyframes wn-girar{to{transform:rotate(360deg)}}
    #${ROOT_ID} .wn-update{margin-top:6px;padding:7px;border-radius:4px;font-size:9px;line-height:13px;background:rgba(18,163,127,.14);border:1px solid #1d5c48;color:#c9f5df}
    #${ROOT_ID} .wn-update[hidden]{display:none}
    #${ROOT_ID} .wn-update.erro{background:rgba(214,57,57,.12);border-color:rgba(214,57,57,.45);color:#ffb4bc}
    #${ROOT_ID} .wn-update.nova{background:rgba(237,150,28,.12);border-color:rgba(237,150,28,.5);color:#f5c77a}
    #${ROOT_ID} .wn-update-acoes{display:flex;gap:5px;margin-top:6px}
    #${ROOT_ID} .wn-update-acoes button{border:0;border-radius:4px;padding:5px 8px;font-size:9px;cursor:pointer;background:linear-gradient(135deg,#12a37f,#0c7a5f);color:#fff}
    #${ROOT_ID} .wn-update-acoes button.sec{background:#0a1f18;border:1px solid #1d4a3b;color:#e3f1eb}
    #${ROOT_ID} .wn-versao{margin-top:6px;text-align:right;font-size:8px;color:#4f6e63}
    #${ROOT_ID} .wn-item-assunto{display:block;font-weight:normal;color:#a9cbbf;font-size:8.5px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px}
    #${ROOT_ID} .wn-content{padding:8px}
    #${ROOT_ID} .wn-date{font-size:9px;color:#8fb3a6;display:flex;justify-content:space-between;margin:0 2px 7px}
    #${ROOT_ID} .wn-date strong{color:#e3f1eb}
    #${ROOT_ID} .wn-stats{display:grid;grid-template-columns:1fr 1fr;gap:5px}
    #${ROOT_ID} .wn-stat{background:linear-gradient(160deg,rgba(18,163,127,.14),rgba(6,22,17,.6));border:1px solid #1b4a3a;border-radius:5px;padding:7px}
    #${ROOT_ID} .wn-stat-label{font-size:8px;color:#8fb3a6}
    #${ROOT_ID} .wn-stat-value{font-size:14px;font-weight:bold;color:#3ddc97;margin-top:4px;text-shadow:0 0 8px rgba(61,220,151,.3)}
    #${ROOT_ID} .wn-ticket{margin-top:6px;background:rgba(10,31,24,.8);border:1px solid #1b4a3a;border-radius:5px;padding:7px;font-size:9px;color:#8fb3a6}
    #${ROOT_ID} .wn-ticket strong{display:block;color:#5fe3a8;font-size:12px;margin-top:3px}
    #${ROOT_ID} .wn-status{margin-top:6px;background:rgba(10,31,24,.8);border:1px solid #143428;border-radius:4px;padding:6px;font-size:9px;color:#8fb3a6}
    #${ROOT_ID} .wn-status.ativo{background:rgba(18,163,127,.25);border-color:#12a37f;color:#c9f5df}
    #${ROOT_ID} .wn-section{font-size:9px;font-weight:bold;margin:8px 0 5px;color:#ffffff}
    #${ROOT_ID} .wn-item{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px solid #12291f;font-size:9px}
    #${ROOT_ID} .wn-item:hover{background:rgba(61,220,151,.05)}
    #${ROOT_ID} .wn-item-ticket{font-weight:bold;color:#5fe3a8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #${ROOT_ID} .wn-item-meta{display:block;font-weight:normal;color:#6f9184;font-size:8px;margin-top:2px}
    #${ROOT_ID} .wn-item-time{color:#e3f1eb;white-space:nowrap}
    #${ROOT_ID} .wn-empty{text-align:center;padding:10px 0;font-size:9px;color:#6f9184}
    #${ROOT_ID} .wn-actions{display:flex;align-items:center;gap:6px;position:sticky;bottom:-8px;z-index:2;margin:10px -8px -8px;padding:10px 8px;background:#06130f;border-top:1px solid #173d31;border-radius:0 0 9px 9px}
    #${ROOT_ID} .wn-actions button{border:1px solid #1d4a3b;border-radius:4px;padding:6px 8px;font-size:9px;cursor:pointer;background:#0a1f18;color:#e3f1eb}
    #${ROOT_ID} .wn-actions button:hover{border-color:#3ddc97;color:#3ddc97}
    #${ROOT_ID} .wn-actions .wn-zerar{margin-left:auto;background:#3a1a1e;border-color:#5c2a30;color:#ffb4bc}
    #${ROOT_ID} .wn-actions .wn-zerar:hover:not(:disabled){border-color:#ff8a8a;color:#ffd0d5}
    #${ROOT_ID} .wn-actions .wn-zerar:disabled{opacity:.4;cursor:not-allowed}
    #${ROOT_ID} .wn-actions .wn-relatorio{background:linear-gradient(135deg,#12a37f,#0c7a5f);border-color:#12a37f;color:#fff}
    #${ROOT_ID} .wn-actions .wn-relatorio:hover{filter:brightness(1.15);color:#fff}

    /* Relatório - paleta Senior X */
    #${ROOT_ID} .wn-rel-overlay{display:none;position:fixed;inset:0;background:rgba(2,12,9,.6);align-items:center;justify-content:center;z-index:2147483647}
    #${ROOT_ID} .wn-rel-overlay.aberto{display:flex}
    #${ROOT_ID} .wn-rel{width:min(760px,94vw);max-height:88vh;display:flex;flex-direction:column;background:radial-gradient(120% 80% at 0% 100%,#0b3a2d 0%,#061611 45%,#040d0a 100%);border:1px solid #173d31;border-radius:10px;box-shadow:0 16px 48px rgba(0,0,0,.7),0 0 0 1px rgba(61,220,151,.06);color:#e3f1eb;font-size:12px;overflow:hidden}
    #${ROOT_ID} .wn-rel-head{display:flex;align-items:center;justify-content:space-between;background:linear-gradient(90deg,#0c6b53 0%,#0a3d30 55%,#06191a 100%);color:#fff;padding:12px 14px;font-weight:bold;font-size:14px;border-bottom:1px solid #1d5c48}
    #${ROOT_ID} .wn-rel-head button{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.08);color:#fff;border-radius:4px;width:24px;height:24px;cursor:pointer;font-size:14px}
    #${ROOT_ID} .wn-rel-head button:hover{background:rgba(255,255,255,.18)}
    #${ROOT_ID} .wn-rel-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #143428;flex-wrap:wrap}
    #${ROOT_ID} .wn-rel-tabs{display:flex;background:#0a1f18;border:1px solid #173d31;border-radius:6px;padding:2px}
    #${ROOT_ID} .wn-rel-tabs button{border:0;background:transparent;color:#8fb3a6;padding:6px 12px;border-radius:5px;cursor:pointer;font-size:12px}
    #${ROOT_ID} .wn-rel-tabs button:hover{color:#e3f1eb}
    #${ROOT_ID} .wn-rel-tabs button.sel{background:linear-gradient(135deg,#12a37f,#0c7a5f);color:#fff;box-shadow:0 0 12px rgba(61,220,151,.25)}
    #${ROOT_ID} .wn-rel-nav{display:flex;align-items:center;gap:6px;margin-left:auto}
    #${ROOT_ID} .wn-rel-busca{position:relative;display:flex;align-items:center;width:200px}
    #${ROOT_ID} .wn-rel-busca svg{position:absolute;left:8px;width:13px;height:13px;stroke:#3ddc97;fill:none;stroke-width:2;pointer-events:none}
    #${ROOT_ID} .wn-rel-busca-input{width:100%;height:28px;box-sizing:border-box;padding:0 26px 0 27px;background:#0a1f18;border:1px solid #1d4a3b;border-radius:5px;color:#e3f1eb;font-size:12px;font-family:inherit;outline:none}
    #${ROOT_ID} .wn-rel-busca-input::placeholder{color:#6f9184}
    #${ROOT_ID} .wn-rel-busca-input::-webkit-search-cancel-button{display:none}
    #${ROOT_ID} .wn-rel-busca-input:focus{border-color:#3ddc97;box-shadow:0 0 10px rgba(61,220,151,.2)}
    #${ROOT_ID} .wn-rel-busca-limpar{position:absolute;right:4px;border:0;background:transparent;color:#8fb3a6;font-size:15px;line-height:1;cursor:pointer;padding:2px 4px}
    #${ROOT_ID} .wn-rel-busca-limpar:hover{color:#fff}
    #${ROOT_ID} .wn-rel-busca-limpar[hidden]{display:none}
    #${ROOT_ID} .wn-bres{margin-bottom:14px;padding:12px;border:1px solid #2a7a5e;border-radius:8px;background:linear-gradient(160deg,rgba(18,163,127,.16),rgba(6,22,17,.7));box-shadow:0 0 0 1px rgba(61,220,151,.06)}
    #${ROOT_ID} .wn-bres-topo{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:10px}
    #${ROOT_ID} .wn-bres-tit{font-size:11px;color:#8fb3a6}
    #${ROOT_ID} .wn-bres-tit strong{display:block;font-size:15px;color:#fff;margin-top:2px}
    #${ROOT_ID} .wn-bres-tit strong a{color:#5fe3a8}
    #${ROOT_ID} .wn-bres-sub{display:block;font-size:11px;color:#a9cbbf;margin-top:2px}
    #${ROOT_ID} .wn-bres-x{border:1px solid #1d4a3b;background:#0a1f18;color:#e3f1eb;border-radius:4px;width:22px;height:22px;cursor:pointer;flex:none}
    #${ROOT_ID} .wn-bres-x:hover{border-color:#3ddc97;color:#3ddc97}
    #${ROOT_ID} .wn-bres .wn-rel-cards{margin-bottom:10px}
    #${ROOT_ID} .wn-bres-periodo{font-size:11px;color:#a9cbbf;margin:0 0 8px}
    #${ROOT_ID} .wn-bres-periodo b{color:#3ddc97}
    #${ROOT_ID} .wn-bres-vazio{font-size:12px;color:#a9cbbf;padding:4px 0}
    #${ROOT_ID} .wn-bres-item{cursor:pointer}
    #${ROOT_ID} .wn-bres-item:hover td{background:rgba(61,220,151,.08)}
    #${ROOT_ID} .wn-rel-nav button{border:1px solid #1d4a3b;background:#0a1f18;color:#e3f1eb;border-radius:5px;padding:5px 9px;cursor:pointer;font-size:12px}
    #${ROOT_ID} .wn-rel-nav button:hover:not(:disabled){border-color:#3ddc97;color:#3ddc97}
    #${ROOT_ID} .wn-rel-nav button:disabled{opacity:.35;cursor:default}
    #${ROOT_ID} .wn-rel-data{position:relative}
    #${ROOT_ID} .wn-rel-periodo{min-width:190px;display:inline-flex;align-items:center;justify-content:center;gap:6px;font-weight:bold;color:#fff;background:#0a1f18;border:1px solid #1d4a3b;border-radius:5px;padding:5px 10px;cursor:pointer;font-size:12px;font-family:inherit}
    #${ROOT_ID} .wn-rel-periodo:hover,#${ROOT_ID} .wn-rel-periodo.aberto{border-color:#3ddc97;box-shadow:0 0 10px rgba(61,220,151,.2)}
    #${ROOT_ID} .wn-rel-periodo svg{width:13px;height:13px;stroke:#3ddc97;fill:none;stroke-width:2}
    #${ROOT_ID} .wn-cal{display:none;position:fixed;top:0;left:0;max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box;width:252px;background:#06150f;border:1px solid #1d4a3b;border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.7);padding:10px;z-index:2147483647}
    #${ROOT_ID} .wn-cal.aberto{display:block}
    #${ROOT_ID} .wn-cal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
    #${ROOT_ID} .wn-cal-head strong{color:#fff;font-size:12px}
    #${ROOT_ID} .wn-cal .wn-cal-head button{padding:0;border:1px solid #1d4a3b;background:#0a1f18;color:#e3f1eb;border-radius:4px;width:24px;height:24px;cursor:pointer}
    #${ROOT_ID} .wn-cal .wn-cal-head button:hover:not(:disabled){border-color:#3ddc97;color:#3ddc97}
    #${ROOT_ID} .wn-cal .wn-cal-head button:disabled{opacity:.3;cursor:default}
    #${ROOT_ID} .wn-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
    #${ROOT_ID} .wn-cal-grid.meses{grid-template-columns:repeat(3,1fr);gap:6px}
    #${ROOT_ID} .wn-cal-dow{text-align:center;font-size:9px;color:#6f9184;padding:2px 0 4px}
    #${ROOT_ID} .wn-cal .wn-cal-cel{position:relative;border:0;padding:0;background:transparent;color:#e3f1eb;font-size:11px;height:28px;border-radius:5px;cursor:pointer;font-family:inherit}
    #${ROOT_ID} .wn-cal .wn-cal-grid.meses .wn-cal-cel{height:34px}
    #${ROOT_ID} .wn-cal .wn-cal-cel:hover:not(:disabled){background:rgba(61,220,151,.12)}
    #${ROOT_ID} .wn-cal .wn-cal-cel.fora{color:#4f6e63}
    #${ROOT_ID} .wn-cal .wn-cal-cel.hoje{box-shadow:inset 0 0 0 1px #3ddc97}
    #${ROOT_ID} .wn-cal .wn-cal-cel.faixa{background:rgba(18,163,127,.22)}
    #${ROOT_ID} .wn-cal .wn-cal-cel.sel{background:linear-gradient(135deg,#12a37f,#0c7a5f);color:#fff;font-weight:bold}
    #${ROOT_ID} .wn-cal .wn-cal-cel:disabled{color:#2f4a40;cursor:default}
    #${ROOT_ID} .wn-cal .wn-cal-cel.tem::after{content:"";position:absolute;left:50%;bottom:3px;width:4px;height:4px;margin-left:-2px;border-radius:50%;background:#3ddc97;box-shadow:0 0 4px #3ddc97}
    #${ROOT_ID} .wn-cal .wn-cal-cel.sel.tem::after{background:#fff;box-shadow:none}
    #${ROOT_ID} .wn-cal-legenda{margin-top:8px;font-size:9px;color:#6f9184;display:flex;align-items:center;gap:5px}
    #${ROOT_ID} .wn-cal-legenda i{width:5px;height:5px;border-radius:50%;background:#3ddc97;display:inline-block}
    #${ROOT_ID} .wn-rel-body{padding:12px 14px;overflow:auto;min-height:260px;box-sizing:border-box}
    #${ROOT_ID} .wn-rel-cards{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:12px}
    #${ROOT_ID} .wn-rel-card{background:linear-gradient(160deg,rgba(18,163,127,.14),rgba(6,22,17,.6));border:1px solid #1b4a3a;border-radius:6px;padding:9px}
    #${ROOT_ID} .wn-rel-card span{display:block;font-size:10px;color:#8fb3a6}
    #${ROOT_ID} .wn-rel-card strong{display:block;font-size:18px;color:#3ddc97;margin-top:4px;text-shadow:0 0 10px rgba(61,220,151,.3)}
    #${ROOT_ID} .wn-rel h4{margin:12px 0 6px;font-size:12px;color:#ffffff;letter-spacing:.3px}
    #${ROOT_ID} .wn-rel table{width:100%;border-collapse:collapse;font-size:12px;color:#e3f1eb}
    #${ROOT_ID} .wn-rel th{text-align:left;font-size:10px;color:#8fb3a6;font-weight:normal;padding:5px 6px;border-bottom:1px solid #1d4a3b}
    #${ROOT_ID} .wn-rel td{color:#e3f1eb;font-size:12px;font-family:inherit;padding:6px;border-bottom:1px solid #12291f;vertical-align:middle}
    #${ROOT_ID} .wn-rel tbody tr:hover td{background:rgba(61,220,151,.05)}
    #${ROOT_ID} .wn-rel td.num,#${ROOT_ID} .wn-rel th.num{text-align:right;white-space:nowrap}
    #${ROOT_ID} .wn-rel tr.vazio td{color:#4f6e63}
    #${ROOT_ID} .wn-rel a{color:#5fe3a8;text-decoration:none}
    #${ROOT_ID} .wn-rel a:hover{color:#9ff0c9;text-decoration:underline}
    #${ROOT_ID} .wn-rel-assunto{display:block;max-width:260px;font-size:10px;color:#8fb3a6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
    #${ROOT_ID} .wn-rel-barra{height:6px;background:#10271f;border-radius:3px;min-width:80px}
    #${ROOT_ID} .wn-rel-barra i{display:block;height:100%;background:linear-gradient(90deg,#0c7a5f,#3ddc97);border-radius:3px;box-shadow:0 0 6px rgba(61,220,151,.45)}
    #${ROOT_ID} .wn-rel-foot{display:flex;gap:8px;justify-content:flex-end;padding:10px 14px;border-top:1px solid #143428;background:rgba(4,13,10,.6)}
    #${ROOT_ID} .wn-rel-foot button{border:0;border-radius:5px;padding:7px 12px;cursor:pointer;font-size:12px;background:linear-gradient(135deg,#12a37f,#0c7a5f);color:#fff}
    #${ROOT_ID} .wn-rel-foot button:hover{filter:brightness(1.15)}
    #${ROOT_ID} .wn-rel-empty{text-align:center;padding:24px 0;color:#6f9184}

    /* Listas limitadas a 4 itens, rolagem pela roda do mouse sem barra visível */
    #${ROOT_ID} .wn-panel,#${ROOT_ID} .wn-rel-body,#${ROOT_ID} .wn-history,#${ROOT_ID} .wn-scroll4{scrollbar-width:none;-ms-overflow-style:none}
    #${ROOT_ID} .wn-panel::-webkit-scrollbar,#${ROOT_ID} .wn-rel-body::-webkit-scrollbar,#${ROOT_ID} .wn-history::-webkit-scrollbar,#${ROOT_ID} .wn-scroll4::-webkit-scrollbar{display:none;width:0;height:0}
    #${ROOT_ID} .wn-history,#${ROOT_ID} .wn-scroll4{overflow-y:auto;overscroll-behavior:contain}
    #${ROOT_ID} .wn-scroll4 th{position:sticky;top:0;z-index:1;background:#071a14}
    #${ROOT_ID} .wn-rel-del{border:0;background:transparent;color:#6f9184;cursor:pointer;font-size:14px;line-height:1;padding:0 4px}
    #${ROOT_ID} .wn-rel-del:hover{color:#ff8a8a}
    /* Modo Zendesk - visual Zendesk Explore (claro) */
    #${ROOT_ID} .wn-rel-foot .wn-rel-zendesk{margin-right:auto;display:inline-flex;align-items:center;gap:6px;background:#0a1f18;border:1px solid #1d4a3b;color:#e3f1eb}
    #${ROOT_ID} .wn-rel-foot .wn-rel-zendesk:hover{border-color:#3ddc97;color:#3ddc97;filter:none}
    #${ROOT_ID} .wn-rel-foot .wn-rel-zendesk svg{width:14px;height:14px;stroke:currentColor;fill:none;stroke-width:2}
    #${ROOT_ID} .wn-z{display:none;position:fixed;inset:16px;z-index:2147483647;flex-direction:column;overflow:hidden;background:#f8f9f9;border-radius:8px;box-shadow:0 20px 60px rgba(0,0,0,.45);font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;color:#2f3941;text-align:left}
    #${ROOT_ID} .wn-z.aberto{display:flex}
    #${ROOT_ID} .wn-z *{box-sizing:border-box}
    #${ROOT_ID} .wn-z-top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;background:#fff;border-bottom:1px solid #d8dcde}
    #${ROOT_ID} .wn-z-titulo{font-size:20px;font-weight:600;color:#2f3941}
    #${ROOT_ID} .wn-z-sub{font-size:12px;color:#68737d;margin-top:2px}
    #${ROOT_ID} .wn-z-impresso{display:none;font-size:12px;color:#68737d;margin-top:4px}
    #${ROOT_ID} .wn-z-acoes{display:flex;gap:8px}
    #${ROOT_ID} .wn-z-acoes button{height:36px;padding:0 16px;border-radius:4px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit}
    #${ROOT_ID} .wn-z-acoes .z-sec{background:#fff;border:1px solid #1f73b7;color:#1f73b7}
    #${ROOT_ID} .wn-z-acoes .z-sec:hover{background:#edf7ff}
    #${ROOT_ID} .wn-z-acoes .z-pri{background:#1f73b7;border:1px solid #1f73b7;color:#fff}
    #${ROOT_ID} .wn-z-acoes .z-pri:hover{background:#144a75}
    #${ROOT_ID} .wn-z-tabs{display:flex;gap:2px;padding:0 20px;background:#fff;border-bottom:1px solid #d8dcde}
    #${ROOT_ID} .wn-z-tab{border:0;border-bottom:3px solid transparent;background:transparent;padding:11px 14px 9px;font-size:13px;color:#68737d;cursor:pointer;font-family:inherit}
    #${ROOT_ID} .wn-z-tab:hover{color:#2f3941}
    #${ROOT_ID} .wn-z-tab.sel{color:#2f3941;border-bottom-color:#1f73b7;font-weight:600}
    #${ROOT_ID} .wn-z-scroll{flex:1;overflow:auto;padding:16px 20px 24px}
    #${ROOT_ID} .wn-z-filtros{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px}
    #${ROOT_ID} .wn-z-campo label{display:block;font-size:13px;font-weight:600;color:#2f3941;margin-bottom:6px}
    #${ROOT_ID} .wn-z-campo select,#${ROOT_ID} .wn-z-campo input{height:38px;min-width:180px;border:1px solid #d8dcde;border-radius:4px;padding:0 10px;background:#fff;color:#2f3941;font-size:13px;font-family:inherit}
    #${ROOT_ID} .wn-z-campo select:focus,#${ROOT_ID} .wn-z-campo input:focus{outline:none;border-color:#1f73b7;box-shadow:0 0 0 3px rgba(31,115,183,.25)}
    #${ROOT_ID} .wn-z-card{background:#fff;border:1px solid #d8dcde;border-radius:4px}
    #${ROOT_ID} .wn-z-card h3{margin:0;padding:12px 14px;font-size:14px;font-weight:600;color:#2f3941;border-bottom:1px solid #e9ebed}
    #${ROOT_ID} .wn-z-card h3 small{font-weight:400;color:#87929d;font-size:12px;margin-left:6px}
    #${ROOT_ID} .wn-z-kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-bottom:12px}
    #${ROOT_ID} .wn-z-kpi .v{text-align:center;font-size:32px;font-weight:300;color:#2f3941;padding:22px 8px 24px}
    #${ROOT_ID} .wn-z-bloco{margin-bottom:12px}
    #${ROOT_ID} .wn-z-grid2{display:grid;grid-template-columns:1.6fr 1fr;gap:12px;margin-bottom:12px}
    #${ROOT_ID} .wn-z-grid2.inverso{grid-template-columns:1fr 1.3fr}
    #${ROOT_ID} .wn-z-corpo{padding:10px 14px}
    #${ROOT_ID} .wn-z-vazio{padding:40px;text-align:center;color:#68737d}
    #${ROOT_ID} .z-svg{width:100%;height:auto;display:block}
    #${ROOT_ID} .z-grid{stroke:#e9ebed;stroke-width:1}
    #${ROOT_ID} .z-ylab{fill:#68737d;font-size:11px;text-anchor:end}
    #${ROOT_ID} .z-xlab{fill:#68737d;font-size:11px;text-anchor:middle}
    #${ROOT_ID} .z-barra{transition:opacity .12s}
    #${ROOT_ID} .z-svg rect[data-tip]:hover{fill:rgba(47,57,65,.05)}
    #${ROOT_ID} .z-ponto{stroke:#fff;stroke-width:1.5}
    #${ROOT_ID} .z-rosca{display:flex;align-items:center;gap:16px}
    #${ROOT_ID} .z-rosca-svg{width:190px;flex:none}
    #${ROOT_ID} .z-fatia{cursor:pointer;transition:stroke-width .12s}
    #${ROOT_ID} .z-fatia:hover{stroke-width:34}
    #${ROOT_ID} .z-rosca-v{font-size:22px;font-weight:300;fill:#2f3941;text-anchor:middle}
    #${ROOT_ID} .z-rosca-l{font-size:11px;fill:#68737d;text-anchor:middle}
    #${ROOT_ID} .z-legenda{flex:1;min-width:0}
    #${ROOT_ID} .z-leg{display:flex;align-items:center;gap:8px;padding:5px 6px;border-radius:4px;font-size:13px}
    #${ROOT_ID} .z-leg i{width:10px;height:10px;border-radius:2px;flex:none}
    #${ROOT_ID} .z-leg span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #${ROOT_ID} .z-leg b{font-weight:600}
    #${ROOT_ID} .z-clicavel{cursor:pointer}
    #${ROOT_ID} .z-clicavel:hover{background:#f3f4f5}
    #${ROOT_ID} .z-hb{display:grid;grid-template-columns:84px 1fr 72px;align-items:center;gap:10px;padding:6px;border-radius:4px;cursor:pointer;font-size:13px}
    #${ROOT_ID} .z-hb:hover{background:#f3f4f5}
    #${ROOT_ID} .z-hb.sel{background:#edf7ff;box-shadow:inset 3px 0 0 #1f73b7}
    #${ROOT_ID} .z-hb-nome{color:#1f73b7;font-weight:600;min-width:0}
    #${ROOT_ID} .z-hb-nome small{display:block;font-weight:400;font-size:11px;color:#68737d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #${ROOT_ID} .z-hb{grid-template-columns:minmax(84px,240px) 1fr 72px}
    #${ROOT_ID} .z-hb-cli .z-hb-nome{color:#2f3941}
    #${ROOT_ID} .wn-z-tabela .z-assunto{max-width:320px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #${ROOT_ID} .z-hb-trilho{height:14px;background:#f3f4f5;border-radius:2px;overflow:hidden}
    #${ROOT_ID} .z-hb-trilho i{display:block;height:100%;background:#78a300}
    #${ROOT_ID} .z-hb-v{text-align:right;font-variant-numeric:tabular-nums}
    #${ROOT_ID} .wn-z-tabela{width:100%;border-collapse:collapse;font-size:13px}
    #${ROOT_ID} .wn-z-tabela th{text-align:left;font-weight:600;color:#68737d;padding:10px 14px;border-bottom:1px solid #d8dcde;cursor:pointer;user-select:none;white-space:nowrap}
    #${ROOT_ID} .wn-z-tabela th:hover{color:#2f3941}
    #${ROOT_ID} .wn-z-tabela td{padding:9px 14px;border-bottom:1px solid #e9ebed;color:#2f3941}
    #${ROOT_ID} .wn-z-tabela tbody tr:nth-child(even) td{background:#f8f9f9}
    #${ROOT_ID} .wn-z-tabela tbody tr:hover td{background:#edf7ff}
    #${ROOT_ID} .wn-z-tabela tfoot td{font-weight:600;border-bottom:0;border-top:2px solid #d8dcde}
    #${ROOT_ID} .wn-z-tabela .num{text-align:right;font-variant-numeric:tabular-nums}
    #${ROOT_ID} .wn-z-tabela a{color:#1f73b7;text-decoration:none}
    #${ROOT_ID} .wn-z-tabela a:hover{text-decoration:underline}
    #${ROOT_ID} .wn-z-tip{display:none;position:fixed;z-index:2147483647;pointer-events:none;background:#2f3941;color:#fff;font-size:12px;line-height:17px;padding:6px 10px;border-radius:4px;white-space:pre;box-shadow:0 4px 12px rgba(0,0,0,.2)}

    /* Impressão / Salvar PDF: só o Modo Zendesk */
    @media print{
        @page{size:A4 landscape;margin:10mm}
        html.wn-z-ativo,html.wn-z-ativo body{height:auto!important;min-height:0!important;overflow:visible!important;background:#fff!important}
        html.wn-z-ativo body>*:not(#${ROOT_ID}){display:none!important}
        html.wn-z-ativo #${ROOT_ID}{position:static!important;left:auto!important;top:auto!important}
        html.wn-z-ativo #${ROOT_ID}>*:not(.wn-z){display:none!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z{position:static!important;inset:auto!important;display:block!important;overflow:visible!important;box-shadow:none!important;border-radius:0!important;background:#fff!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z-scroll{overflow:visible!important;padding:12px 0 0!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z-top{padding:0 0 10px!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z-noprint,html.wn-z-ativo #${ROOT_ID} .wn-z-tip{display:none!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z-impresso{display:block!important}
        html.wn-z-ativo #${ROOT_ID} .wn-z-card,html.wn-z-ativo #${ROOT_ID} .wn-z-tabela tr{break-inside:avoid}
        html.wn-z-ativo #${ROOT_ID} .wn-z *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
    }
    /* Aviso de meta diária */
    #${ROOT_ID} .wn-meta{position:fixed;left:var(--wn-meta-esquerda);bottom:var(--wn-meta-baixo);--wn-meta-esquerda:60px;--wn-meta-baixo:56px;z-index:2147483647;width:320px;display:flex;gap:12px;align-items:flex-start;padding:14px 14px 16px;border-radius:10px;background:radial-gradient(140% 120% at 0% 100%,#0b3a2d 0%,#061611 55%,#040d0a 100%);border:1px solid #1d5c48;box-shadow:0 14px 40px rgba(0,0,0,.45),0 0 18px rgba(61,220,151,.18);color:#e3f1eb;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;overflow:hidden;animation:wn-meta-in .35s ease-out}
    #${ROOT_ID} .wn-meta.saindo{animation:wn-meta-out .3s ease-in forwards}
    #${ROOT_ID} .wn-meta-icone{flex:none;width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#12a37f,#0c7a5f);box-shadow:0 0 12px rgba(61,220,151,.45)}
    #${ROOT_ID} .wn-meta-icone svg{width:20px;height:20px;stroke:#fff;fill:none;stroke-width:2.4}
    #${ROOT_ID} .wn-meta-txt{flex:1;min-width:0}
    #${ROOT_ID} .wn-meta-txt strong{display:block;font-size:14px;color:#fff;margin-bottom:3px}
    #${ROOT_ID} .wn-meta-txt span{display:block;font-size:12px;line-height:17px;color:#a9cbbf}
    #${ROOT_ID} .wn-meta-txt b{color:#3ddc97}
    #${ROOT_ID} .wn-meta-x{flex:none;border:0;background:transparent;color:#8fb3a6;font-size:18px;line-height:1;cursor:pointer;padding:0 2px}
    #${ROOT_ID} .wn-meta-x:hover{color:#fff}
    #${ROOT_ID} .wn-meta-barra{position:absolute;left:0;bottom:0;height:3px;width:100%;background:linear-gradient(90deg,#0c7a5f,#3ddc97);transform-origin:left;animation:wn-meta-tempo linear forwards}
    @keyframes wn-meta-in{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:none}}
    @keyframes wn-meta-out{to{opacity:0;transform:translateY(20px)}}
    @keyframes wn-meta-tempo{from{transform:scaleX(1)}to{transform:scaleX(0)}}
    @media print{#${ROOT_ID} .wn-meta{display:none!important}}
    `;

    const ICONE = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>`;

    function criarPainel() {
        if (!document.body || document.getElementById(ROOT_ID)) return;

        const root = document.createElement('div');
        root.id = ROOT_ID;
        root.innerHTML = `
            <style>${CSS}</style>
            <button class="wn-trigger" aria-label="Abrir controle de horas">${ICONE}</button>
            <span class="wn-tip" role="tooltip">Apontamento de Horas - Senior</span>
            <section class="wn-panel">
                <header class="wn-header">
                    <span class="wn-header-title">${ICONE} Controle de Horas</span>
                    <span class="wn-header-acoes">
                        <button class="wn-hbtn wn-atualizacao" title="Verificar atualização no GitHub" aria-label="Verificar atualização"><svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"></path></svg><i class="wn-hbtn-ponto"></i></button>
                        <button class="wn-hbtn wn-backup" title="Backup: baixar todos os apontamentos (.json)" aria-label="Fazer backup"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"></path></svg></button>
                        <button class="wn-hbtn wn-restaurar" title="Restaurar: importar um backup (.json)" aria-label="Restaurar backup"><svg viewBox="0 0 24 24"><path d="M12 20V9M7 14l5-5 5 5M5 4h14"></path></svg></button>
                        <button class="wn-min">−</button>
                    </span>
                    <input type="file" class="wn-arquivo" accept=".json,application/json" hidden>
                </header>
                <div class="wn-content">
                    <div class="wn-date">
                        <span>Data: <span class="wn-data"></span></span>
                        <strong class="wn-clock"></strong>
                    </div>
                    <div class="wn-stats">
                        <div class="wn-stat">
                            <div class="wn-stat-label">Apontamentos</div>
                            <div class="wn-stat-value wn-count">0</div>
                        </div>
                        <div class="wn-stat">
                            <div class="wn-stat-label">Total do dia</div>
                            <div class="wn-stat-value wn-total">00:00:00</div>
                        </div>
                    </div>
                    <div class="wn-progresso">
                        <div class="wn-prog-topo">
                            <span class="wn-prog-titulo">Meta do dia</span>
                            <span class="wn-prog-pct">0%</span>
                        </div>
                        <div class="wn-prog-trilho"><i class="wn-prog-barra"></i></div>
                        <div class="wn-prog-info">
                            <span class="wn-prog-txt"></span>
                            <span class="wn-semana"></span>
                        </div>
                    </div>
                    <div class="wn-ticket">
                        Ticket atual detectado
                        <strong class="wn-ticket-current">#—</strong>
                        <span class="wn-ticket-assunto"></span>
                    </div>
                    <div class="wn-lembrete-backup" hidden></div>
                    <div class="wn-update" hidden></div>
                    <div class="wn-versao"></div>
                    <div class="wn-status">Aguardando apontamento de horas.</div>
                    <div class="wn-section">Histórico de hoje</div>
                    <div class="wn-history"></div>
                    <div class="wn-actions">
                        <button class="wn-atualizar">Atualizar</button>
                        <button class="wn-relatorio">Relatório</button>
                        <button class="wn-zerar" ${PERMITIR_ZERAR_DIA ? '' : 'disabled title="Desabilitado. Para remover um apontamento, use o × na aba Dia do relatório."'}>Zerar dia</button>
                    </div>
                </div>
            </section>
            <div class="wn-rel-overlay">
                <div class="wn-rel" role="dialog" aria-modal="true" aria-label="Relatório de horas">
                    <div class="wn-rel-head">
                        <span>Relatório de horas apontadas</span>
                        <button class="wn-rel-fechar" aria-label="Fechar">×</button>
                    </div>
                    <div class="wn-rel-bar">
                        <div class="wn-rel-tabs">
                            <button data-tipo="dia">Dia</button>
                            <button data-tipo="semana">Semana</button>
                            <button data-tipo="mes">Mês</button>
                        </div>
                        <div class="wn-rel-busca">
                            <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-4-4"></path></svg>
                            <input type="search" class="wn-rel-busca-input" placeholder="Pesquisar ticket" aria-label="Pesquisar ticket" autocomplete="off">
                            <button class="wn-rel-busca-limpar" aria-label="Limpar pesquisa" hidden>×</button>
                        </div>
                        <div class="wn-rel-nav">
                            <button class="wn-rel-ant" aria-label="Período anterior">‹</button>
                            <div class="wn-rel-data">
                                <button class="wn-rel-periodo" aria-haspopup="dialog" title="Escolher data"></button>
                                <div class="wn-cal" role="dialog" aria-label="Escolher data"></div>
                            </div>
                            <button class="wn-rel-prox" aria-label="Próximo período">›</button>
                            <button class="wn-rel-hoje">Hoje</button>
                        </div>
                    </div>
                    <div class="wn-rel-body"></div>
                    <div class="wn-rel-foot">
                        <button class="wn-rel-zendesk" title="Relatório interativo com gráficos e opção de salvar em PDF"><svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"></path></svg>Modo Zendesk</button>
                        <button class="wn-rel-csv">Exportar CSV</button>
                    </div>
                </div>
            </div>
        `;

        document.body.appendChild(root);
        configurarRelatorio(root);

        root.querySelector('.wn-trigger').addEventListener('click', () => {
            const aberto = root.querySelector('.wn-panel').classList.toggle('aberto');
            root.querySelector('.wn-trigger').classList.toggle('ativo', aberto);
            atualizarPainel();
        });

        root.querySelector('.wn-min').addEventListener('click', () => {
            root.querySelector('.wn-panel').classList.remove('aberto');
            root.querySelector('.wn-trigger').classList.remove('ativo');
        });

        root.querySelector('.wn-atualizar').addEventListener('click', atualizarPainel);

        root.querySelector('.wn-zerar').addEventListener('click', () => {
            if (!PERMITIR_ZERAR_DIA) return;
            if (!confirm('Deseja apagar os apontamentos de hoje?')) return;
            salvar(registros().filter(r => r.data !== dataBrasilia()));
            atualizarPainel();
        });

        root.querySelector('.wn-backup').addEventListener('click', fazerBackup);
        root.querySelector('.wn-atualizacao').addEventListener('click', () => verificarAtualizacao(true));
        root.querySelector('.wn-update').addEventListener('click', e => {
            if (e.target.closest('[data-wn-instalar]')) instalarAtualizacao();
            if (e.target.closest('[data-wn-fechar-update]')) root.querySelector('.wn-update').hidden = true;
        });
        root.querySelector('.wn-versao').textContent = `v${versaoInstalada()}`;
        root.querySelector('.wn-lembrete-backup').addEventListener('click', fazerBackup);
        root.querySelector('.wn-restaurar').addEventListener('click', () => root.querySelector('.wn-arquivo').click());
        root.querySelector('.wn-arquivo').addEventListener('change', e => {
            const arquivo = e.target.files && e.target.files[0];
            e.target.value = '';
            if (arquivo) restaurarBackup(arquivo);
        });

        atualizarPainel();
    }

    function escaparHTML(v) {
        return String(v ?? '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[c]);
    }

    function atualizarStatus(root) {
        const status = root.querySelector('.wn-status');
        const p = lerPendente();

        if (p && !p.decisao && Date.now() - p.visto < MODAL_ORFAO_MS) {
            status.classList.add('ativo');
            status.textContent = `Modal de apontamento aberto — Ticket #${p.ticket || '?'} — ${p.valor || '...'}`;
            return;
        }

        status.classList.remove('ativo');
        const hoje = registros().filter(r => r.data === dataBrasilia());
        const ultimo = hoje[hoje.length - 1];
        status.textContent = ultimo
            ? `Último: Ticket #${ultimo.ticket} — ${ultimo.duracao} (${ultimo.origem || 'enviar tempo'})`
            : 'Aguardando apontamento de horas.';
    }

    function atualizarPainel() {
        const root = document.getElementById(ROOT_ID);
        if (!root) return;

        const hoje = registros().filter(r => r.data === dataBrasilia());
        const total = hoje.reduce((s, r) => s + Number(r.segundos || 0), 0);

        root.querySelector('.wn-data').textContent = dataBrasilia().split('-').reverse().join('/');
        root.querySelector('.wn-clock').textContent = horaBrasilia();
        root.querySelector('.wn-count').textContent = hoje.length;
        root.querySelector('.wn-total').textContent = formatar(total);
        atualizarTicketAtual(root);
        atualizarProgresso(root, total);
        atualizarLembreteBackup(root);

        atualizarStatus(root);

        const infos = infoPorTicket();

        root.querySelector('.wn-history').innerHTML = hoje.length
            ? agruparPorTicket(hoje).map(g => `
                <div class="wn-item" title="${escaparHTML(rotuloTicket(g.ticket, infos) + '\n' + g.detalhe)}">
                    <span class="wn-item-ticket">
                        #${escaparHTML(g.ticket)}
                        ${infos.get(g.ticket) && infos.get(g.ticket).assunto ? `<span class="wn-item-assunto">${escaparHTML(infos.get(g.ticket).assunto)}</span>` : ''}
                        <span class="wn-item-meta">${g.qtd} ${g.qtd === 1 ? 'apontamento' : 'apontamentos'} · último ${escaparHTML(g.ultimaHora)}</span>
                    </span>
                    <span class="wn-item-time">${formatar(g.segundos)}</span>
                </div>`).join('')
            : `<div class="wn-empty">Nenhum apontamento registrado hoje.</div>`;

        limitarQuatro(root.querySelector('.wn-history'), '.wn-item');
    }

    function atualizarTicketAtual(root) {
        const t = identificarTicket();
        root.querySelector('.wn-ticket-current').textContent = '#' + (t || '—');
        const info = t ? lerInfoTicket(t) : null;
        const partes = info ? [info.assunto, info.cliente].filter(Boolean) : [];
        const el = root.querySelector('.wn-ticket-assunto');
        el.textContent = partes.join(' · ');
        el.title = partes.join('\n');
    }

    function totalSemana() {
        const [ini, fim] = intervalo('semana', dataBrasilia());
        return registros()
            .filter(r => r.data >= ini && r.data <= fim)
            .reduce((s, r) => s + Number(r.segundos || 0), 0);
    }

    function atualizarProgresso(root, totalDia) {
        const caixa = root.querySelector('.wn-progresso');
        const metaSeg = Math.round(META_DIARIA_HORAS * 3600);
        root.querySelector('.wn-semana').textContent = `Semana: ${formatar(totalSemana())}`;

        if (!metaSeg) {
            caixa.querySelector('.wn-prog-topo').style.display = 'none';
            caixa.querySelector('.wn-prog-trilho').style.display = 'none';
            caixa.querySelector('.wn-prog-txt').textContent = '';
            return;
        }

        const pct = Math.floor((totalDia / metaSeg) * 100);
        const ok = totalDia >= metaSeg;
        caixa.classList.toggle('ok', ok);
        caixa.querySelector('.wn-prog-titulo').textContent = `Meta do dia (${formatar(metaSeg)})`;
        caixa.querySelector('.wn-prog-pct').textContent = `${pct}%`;
        caixa.querySelector('.wn-prog-barra').style.width = `${Math.min(100, pct)}%`;
        caixa.querySelector('.wn-prog-txt').textContent = ok
            ? `✓ Meta atingida${totalDia > metaSeg ? ` (+${formatar(totalDia - metaSeg)})` : ''}`
            : `Faltam ${formatar(metaSeg - totalDia)}`;
    }

    // Último dado conhecido (assunto/cliente) de cada ticket, considerando todos os registros
    function infoPorTicket() {
        const mapa = new Map();
        registros()
            .slice()
            .sort((x, y) => String(x.criadoEm || x.data).localeCompare(String(y.criadoEm || y.data)))
            .forEach(r => {
            const t = String(r.ticket);
            const atual = mapa.get(t) || { assunto: '', cliente: '', organizacao: '' };
            mapa.set(t, {
                assunto: r.assunto || atual.assunto,
                cliente: r.cliente || atual.cliente,
                organizacao: r.organizacao || atual.organizacao
            });
        });
        return mapa;
    }

    function rotuloTicket(ticket, infos) {
        const i = infos.get(String(ticket));
        return `#${ticket}${i && i.assunto ? ` — ${i.assunto}` : ''}${i && i.cliente ? ` (${i.cliente})` : ''}`;
    }

    // Mostra só 4 itens; o resto aparece rolando a roda do mouse (sem barra)
    function limitarQuatro(box, seletorItens) {
        if (!box) return;

        if (!box.dataset.wnRolagem) {
            box.dataset.wnRolagem = '1';
            box.addEventListener('scroll', () => indicarMais(box), { passive: true });
        }

        const itens = box.querySelectorAll(seletorItens);

        if (itens.length <= 4) {
            box.style.maxHeight = '';
            indicarMais(box);
            return;
        }

        if (!box.offsetParent) return; // oculto: mede quando ficar visível

        const topo = box.getBoundingClientRect().top;
        const fim = itens[3].getBoundingClientRect().bottom;
        box.style.maxHeight = `${Math.ceil(fim - topo + box.scrollTop)}px`;
        indicarMais(box);
    }

    // Degradê sutil em cima/embaixo indicando que há mais itens
    function indicarMais(box) {
        const cima = box.scrollTop > 2;
        const baixo = box.scrollTop + box.clientHeight < box.scrollHeight - 2;
        const mascara = cima && baixo
            ? 'linear-gradient(to bottom,transparent 0,#000 14px,#000 calc(100% - 18px),transparent 100%)'
            : baixo
                ? 'linear-gradient(to bottom,#000 calc(100% - 18px),transparent 100%)'
                : cima
                    ? 'linear-gradient(to bottom,transparent 0,#000 14px)'
                    : '';
        box.style.maskImage = mascara;
        box.style.webkitMaskImage = mascara;
    }

    // Soma os apontamentos do mesmo ticket; o mais recente fica no topo
    function agruparPorTicket(lista) {
        const grupos = new Map();

        lista.forEach((r, i) => {
            const chave = String(r.ticket);
            const g = grupos.get(chave) || { ticket: chave, qtd: 0, segundos: 0, ultimaHora: '', ordem: 0, partes: [] };
            g.qtd += 1;
            g.segundos += Number(r.segundos || 0);
            g.ultimaHora = r.hora || g.ultimaHora;
            g.ordem = i;
            g.partes.push(`${r.hora || '--:--:--'} — ${r.duracao}${r.origem === 'fechamento automático' ? ' (automático)' : ''}`);
            grupos.set(chave, g);
        });

        return [...grupos.values()]
            .sort((a, b) => b.ordem - a.ordem)
            .map(g => ({ ...g, detalhe: g.partes.join('\n') }));
    }

    // =========================================================
    // RELATÓRIO (dia / semana / mês)
    // =========================================================

    const DIAS_SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

    const relEstado = { tipo: 'dia', ref: null };

    // Datas tratadas como UTC puro para não sofrer com fuso/horário de verão
    function paraData(iso) {
        const [a, m, d] = iso.split('-').map(Number);
        return new Date(Date.UTC(a, m - 1, d));
    }

    function paraISO(dt) {
        return dt.toISOString().slice(0, 10);
    }

    function somarDias(iso, n) {
        const dt = paraData(iso);
        dt.setUTCDate(dt.getUTCDate() + n);
        return paraISO(dt);
    }

    function dataBR(iso) {
        return iso.split('-').reverse().join('/');
    }

    function intervalo(tipo, ref) {
        if (tipo === 'dia') return [ref, ref];

        if (tipo === 'semana') {
            const dow = paraData(ref).getUTCDay(); // 0 = domingo
            const inicio = somarDias(ref, dow === 0 ? -6 : 1 - dow); // segunda-feira
            return [inicio, somarDias(inicio, 6)];
        }

        const [a, m] = ref.split('-').map(Number);
        const fim = new Date(Date.UTC(a, m, 0)); // último dia do mês
        return [`${a}-${String(m).padStart(2, '0')}-01`, paraISO(fim)];
    }

    function deslocar(tipo, ref, n) {
        if (tipo === 'dia') return somarDias(ref, n);
        if (tipo === 'semana') return somarDias(ref, 7 * n);
        const [a, m] = ref.split('-').map(Number);
        return paraISO(new Date(Date.UTC(a, m - 1 + n, 1)));
    }

    function rotuloPeriodo(tipo, inicio, fim) {
        if (tipo === 'dia') return `${DIAS_SEMANA[paraData(inicio).getUTCDay()]}, ${dataBR(inicio)}`;
        if (tipo === 'semana') return `${dataBR(inicio).slice(0, 5)} a ${dataBR(fim)}`;
        const [a, m] = inicio.split('-').map(Number);
        return `${MESES[m - 1]} de ${a}`;
    }

    function linkTicket(t) {
        return /^\d+$/.test(String(t))
            ? `<a href="/agent/tickets/${t}" target="_top">#${t}</a>`
            : `#${escaparHTML(t)}`;
    }

    function barra(valor, max) {
        const pct = max ? Math.round((valor / max) * 100) : 0;
        return `<div class="wn-rel-barra"><i style="width:${pct}%"></i></div>`;
    }

    function dadosPeriodo() {
        const [inicio, fim] = intervalo(relEstado.tipo, relEstado.ref);
        const lista = registros()
            .filter(r => r.data >= inicio && r.data <= fim)
            .sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || '')));
        return { inicio, fim, lista };
    }

    function renderizarRelatorio(root) {
        const { inicio, fim, lista } = dadosPeriodo();
        const tipo = relEstado.tipo;

        root.querySelectorAll('.wn-rel-tabs button').forEach(b =>
            b.classList.toggle('sel', b.dataset.tipo === tipo)
        );
        root.querySelector('.wn-rel-periodo').innerHTML = ICONE_CAL + escaparHTML(rotuloPeriodo(tipo, inicio, fim));
        if (calendarioAberto(root)) renderizarCalendario(root);
        root.querySelector('.wn-rel-prox').disabled = fim >= dataBrasilia();

        const corpo = root.querySelector('.wn-rel-body');
        const htmlBusca = renderizarBusca(inicio, fim);

        if (!lista.length) {
            corpo.innerHTML = htmlBusca + '<div class="wn-rel-empty">Nenhum apontamento neste período.</div>';
            corpo.querySelectorAll('.wn-scroll4').forEach(box => limitarQuatro(box, 'tbody tr'));
            return;
        }

        const total = lista.reduce((s, r) => s + Number(r.segundos || 0), 0);

        // por ticket
        const porTicket = new Map();
        lista.forEach(r => {
            const g = porTicket.get(r.ticket) || { ticket: r.ticket, qtd: 0, seg: 0 };
            g.qtd += 1;
            g.seg += Number(r.segundos || 0);
            porTicket.set(r.ticket, g);
        });
        const tickets = [...porTicket.values()].sort((a, b) => b.seg - a.seg);

        // por dia
        const porDia = new Map();
        lista.forEach(r => {
            const g = porDia.get(r.data) || { qtd: 0, seg: 0, tickets: new Set() };
            g.qtd += 1;
            g.seg += Number(r.segundos || 0);
            g.tickets.add(r.ticket);
            porDia.set(r.data, g);
        });
        const diasTrabalhados = porDia.size;

        let html = `
            <div class="wn-rel-cards">
                <div class="wn-rel-card"><span>Total apontado</span><strong>${formatar(total)}</strong></div>
                <div class="wn-rel-card"><span>Apontamentos</span><strong>${lista.length}</strong></div>
                <div class="wn-rel-card"><span>Tickets</span><strong>${tickets.length}</strong></div>
                <div class="wn-rel-card"><span>${tipo === 'dia' ? 'Média por ticket' : 'Média por dia apontado'}</span>
                    <strong>${formatar(tipo === 'dia' ? total / tickets.length : total / diasTrabalhados)}</strong></div>
            </div>`;

        if (tipo !== 'dia') {
            const maxDia = Math.max(...[...porDia.values()].map(g => g.seg));
            let linhas = '';
            for (let d = inicio; d <= fim; d = somarDias(d, 1)) {
                const g = porDia.get(d);
                const nome = DIAS_SEMANA[paraData(d).getUTCDay()];
                linhas += g
                    ? `<tr><td>${nome}, ${dataBR(d)}</td><td class="num">${g.tickets.size}</td><td class="num">${g.qtd}</td><td>${barra(g.seg, maxDia)}</td><td class="num">${formatar(g.seg)}</td></tr>`
                    : `<tr class="vazio"><td>${nome}, ${dataBR(d)}</td><td class="num">—</td><td class="num">—</td><td></td><td class="num">00:00:00</td></tr>`;
            }
            html += `
                <h4>Por dia</h4>
                <table>
                    <thead><tr><th>Dia</th><th class="num">Tickets</th><th class="num">Apont.</th><th></th><th class="num">Total</th></tr></thead>
                    <tbody>${linhas}</tbody>
                </table>`;
        }

        const maxTicket = tickets[0].seg;
        const infos = infoPorTicket();
        const celTicket = t => {
            const i = infos.get(String(t));
            return `${linkTicket(t)}${i && i.assunto ? `<span class="wn-rel-assunto" title="${escaparHTML(rotuloTicket(t, infos))}">${escaparHTML(i.assunto)}</span>` : ''}`;
        };
        html += `
            <h4>Por ticket</h4>
            <div class="wn-scroll4">
            <table>
                <thead><tr><th>Ticket</th><th class="num">Apont.</th><th></th><th class="num">% do período</th><th class="num">Total</th></tr></thead>
                <tbody>${tickets.map(g => `
                    <tr>
                        <td>${celTicket(g.ticket)}</td>
                        <td class="num">${g.qtd}</td>
                        <td>${barra(g.seg, maxTicket)}</td>
                        <td class="num">${percentual(g.seg, total)}</td>
                        <td class="num">${formatar(g.seg)}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
            </div>`;

        if (tipo === 'dia') {
            html += `
                <h4>Apontamentos do dia</h4>
                <div class="wn-scroll4">
                <table>
                    <thead><tr><th>Hora</th><th>Ticket</th><th>Origem</th><th class="num">Duração</th><th></th></tr></thead>
                    <tbody>${lista.map(r => `
                        <tr>
                            <td>${escaparHTML(r.hora || '—')}</td>
                            <td>${celTicket(r.ticket)}</td>
                            <td>${escaparHTML(r.origem || 'enviar tempo')}</td>
                            <td class="num">${escaparHTML(r.duracao)}</td>
                            <td class="num"><button class="wn-rel-del" data-id="${escaparHTML(r.id)}" title="Remover apontamento">×</button></td>
                        </tr>`).join('')}
                    </tbody>
                </table>
                </div>`;
        }

        corpo.innerHTML = htmlBusca + html;
        corpo.querySelectorAll('.wn-scroll4').forEach(box => limitarQuatro(box, 'tbody tr'));
    }

    function percentual(parte, total) {
        if (!total || !parte) return '0%';
        const pct = (parte / total) * 100;
        return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
    }

    function removerApontamento(id) {
        const r = registros().find(x => x.id === id);
        if (!r) return;
        if (!confirm(`Remover o apontamento de ${r.duracao} do ticket #${r.ticket} (${r.hora || ''})?`)) return;
        salvar(registros().filter(x => x.id !== id));
    }

    function exportarCSV() {
        const { inicio, fim, lista } = dadosPeriodo();

        if (!lista.length) {
            alert('Nenhum apontamento neste período.');
            return;
        }

        const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const infos = infoPorTicket();
        const linhas = [['Data', 'Hora', 'Ticket', 'Assunto', 'Cliente', 'Organização', 'Duração', 'Segundos', 'Origem'].map(esc).join(';')];

        lista.forEach(r => {
            const i = infos.get(String(r.ticket)) || {};
            linhas.push([
                dataBR(r.data), r.hora || '', r.ticket,
                i.assunto || r.assunto || '', i.cliente || r.cliente || '', i.organizacao || r.organizacao || '',
                r.duracao, r.segundos, r.origem || 'enviar tempo'
            ].map(esc).join(';'));
        });

        const total = lista.reduce((s, r) => s + Number(r.segundos || 0), 0);
        linhas.push(['', '', 'TOTAL', '', '', '', formatar(total), total, ''].map(esc).join(';'));

        // BOM para o Excel abrir acentos corretamente
        const blob = new Blob(['﻿' + linhas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `horas_${relEstado.tipo}_${inicio}${inicio !== fim ? '_a_' + fim : ''}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    // ---------- Calendário ----------

    const ICONE_CAL = '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M3 10h18M8 3v4M16 3v4"></path></svg>';
    const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
    const calEstado = { ano: 0, mes: 0 }; // mês/ano exibidos no calendário

    function calendarioAberto(root) {
        return root.querySelector('.wn-cal').classList.contains('aberto');
    }

    function abrirCalendario(root) {
        const [a, m] = relEstado.ref.split('-').map(Number);
        calEstado.ano = a;
        calEstado.mes = m - 1;
        root.querySelector('.wn-cal').classList.add('aberto');
        root.querySelector('.wn-rel-periodo').classList.add('aberto');
        renderizarCalendario(root);
        posicionarCalendario(root);
    }

    // Posição fixa na tela: o calendário não é cortado pelo relatório
    function posicionarCalendario(root) {
        const cal = root.querySelector('.wn-cal');
        if (!cal.classList.contains('aberto')) return;
        const r = root.querySelector('.wn-rel-periodo').getBoundingClientRect();
        const largura = cal.offsetWidth;
        const altura = cal.offsetHeight;
        let left = r.left + r.width / 2 - largura / 2;
        left = Math.max(8, Math.min(left, window.innerWidth - largura - 8));
        let top = r.bottom + 6;
        if (top + altura > window.innerHeight - 8) {
            top = Math.max(8, r.top - altura - 6); // sem espaço embaixo: abre para cima
        }
        cal.style.left = `${left}px`;
        cal.style.top = `${top}px`;
    }

    function fecharCalendario(root) {
        root.querySelector('.wn-cal').classList.remove('aberto');
        root.querySelector('.wn-rel-periodo').classList.remove('aberto');
    }

    function renderizarCalendario(root) {
        const cal = root.querySelector('.wn-cal');
        const hoje = dataBrasilia();
        const comApontamento = new Set(registros().map(r => r.data));
        const [selIni, selFim] = intervalo(relEstado.tipo, relEstado.ref);

        if (relEstado.tipo === 'mes') {
            const ano = calEstado.ano;
            const mesesComDados = new Set([...comApontamento].map(d => d.slice(0, 7)));
            let celulas = '';
            for (let m = 0; m < 12; m++) {
                const chave = `${ano}-${String(m + 1).padStart(2, '0')}`;
                const futuro = `${chave}-01` > hoje;
                const cls = ['wn-cal-cel',
                    selIni.startsWith(chave) ? 'sel' : '',
                    hoje.startsWith(chave) ? 'hoje' : '',
                    mesesComDados.has(chave) ? 'tem' : ''].join(' ');
                celulas += `<button class="${cls}" data-data="${chave}-01" ${futuro ? 'disabled' : ''}>${MESES_CURTOS[m]}</button>`;
            }
            cal.innerHTML = `
                <div class="wn-cal-head">
                    <button data-nav="-12" aria-label="Ano anterior">‹</button>
                    <strong>${ano}</strong>
                    <button data-nav="12" aria-label="Próximo ano" ${ano >= Number(hoje.slice(0, 4)) ? 'disabled' : ''}>›</button>
                </div>
                <div class="wn-cal-grid meses">${celulas}</div>
                <div class="wn-cal-legenda"><i></i> mês com apontamentos</div>`;
            return;
        }

        const primeiro = paraISO(new Date(Date.UTC(calEstado.ano, calEstado.mes, 1)));
        const dow = paraData(primeiro).getUTCDay();
        const inicioGrade = somarDias(primeiro, dow === 0 ? -6 : 1 - dow); // começa na segunda
        const mesAtualChave = primeiro.slice(0, 7);

        let celulas = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
            .map(d => `<div class="wn-cal-dow">${d}</div>`).join('');

        for (let i = 0; i < 42; i++) {
            const d = somarDias(inicioGrade, i);
            const naFaixa = d >= selIni && d <= selFim;
            const cls = ['wn-cal-cel',
                d.slice(0, 7) !== mesAtualChave ? 'fora' : '',
                d === hoje ? 'hoje' : '',
                naFaixa ? (relEstado.tipo === 'dia' || d === selIni || d === selFim ? 'sel' : 'faixa') : '',
                comApontamento.has(d) ? 'tem' : ''].join(' ');
            celulas += `<button class="${cls}" data-data="${d}" ${d > hoje ? 'disabled' : ''} title="${dataBR(d)}">${Number(d.slice(8))}</button>`;
        }

        const ultimoMes = mesAtualChave >= hoje.slice(0, 7);
        cal.innerHTML = `
            <div class="wn-cal-head">
                <button data-nav="-1" aria-label="Mês anterior">‹</button>
                <strong>${MESES[calEstado.mes]} de ${calEstado.ano}</strong>
                <button data-nav="1" aria-label="Próximo mês" ${ultimoMes ? 'disabled' : ''}>›</button>
            </div>
            <div class="wn-cal-grid">${celulas}</div>
            <div class="wn-cal-legenda"><i></i> dia com apontamentos${relEstado.tipo === 'semana' ? ' · clique em um dia para ver a semana' : ''}</div>`;
    }

    function configurarCalendario(root) {
        const cal = root.querySelector('.wn-cal');
        const botao = root.querySelector('.wn-rel-periodo');

        botao.addEventListener('click', e => {
            e.stopPropagation();
            if (calendarioAberto(root)) fecharCalendario(root);
            else abrirCalendario(root);
        });

        cal.addEventListener('click', e => {
            e.stopPropagation();
            const nav = e.target.closest('[data-nav]');
            if (nav && !nav.disabled) {
                const passo = Number(nav.dataset.nav);
                const dt = new Date(Date.UTC(calEstado.ano, calEstado.mes + passo, 1));
                calEstado.ano = dt.getUTCFullYear();
                calEstado.mes = dt.getUTCMonth();
                renderizarCalendario(root);
                posicionarCalendario(root);
                return;
            }
            const cel = e.target.closest('.wn-cal-cel');
            if (cel && !cel.disabled) {
                relEstado.ref = cel.dataset.data;
                fecharCalendario(root);
                renderizarRelatorio(root);
            }
        });

        window.addEventListener('resize', () => posicionarCalendario(root));
        root.querySelector('.wn-rel-body').addEventListener('scroll', () => posicionarCalendario(root));

        // clique fora fecha o calendário
        root.querySelector('.wn-rel').addEventListener('click', () => {
            if (calendarioAberto(root)) fecharCalendario(root);
        });
    }

    // =========================================================
    // PESQUISA DE TICKET NO RELATÓRIO
    // =========================================================
    // Procura em TODOS os apontamentos guardados (não só no período exibido).

    const relBusca = { termo: '' };

    function renderizarBusca(inicioPeriodo, fimPeriodo) {
        const termo = relBusca.termo.trim().replace(/^#/, '');
        if (!termo) return '';

        const todos = registros();
        const infos = infoPorTicket();
        const soNumero = /^\d+$/.test(termo);
        const t = termo.toLowerCase();

        // tickets que combinam com a pesquisa
        const encontrados = [...new Set(todos.map(r => String(r.ticket)))].filter(tk => {
            if (soNumero) return tk.includes(termo);
            const i = infos.get(tk) || {};
            return `${i.assunto || ''} ${i.cliente || ''} ${i.organizacao || ''}`.toLowerCase().includes(t);
        });

        const fecharBtn = '<button class="wn-bres-x" data-busca-limpar aria-label="Fechar pesquisa">×</button>';

        if (!encontrados.length) {
            return `<div class="wn-bres"><div class="wn-bres-topo">
                <div class="wn-bres-tit">Pesquisa: "${escaparHTML(termo)}"
                    <span class="wn-bres-vazio">Nenhum apontamento encontrado para esse ticket.</span></div>
                ${fecharBtn}</div></div>`;
        }

        const exato = soNumero && encontrados.includes(termo) ? termo : (encontrados.length === 1 ? encontrados[0] : null);

        // vários tickets parecidos: lista para escolher
        if (!exato) {
            const linhas = encontrados.map(tk => {
                const regs = todos.filter(r => String(r.ticket) === tk);
                const seg = regs.reduce((a, r) => a + Number(r.segundos || 0), 0);
                const i = infos.get(tk) || {};
                return { tk, seg, qtd: regs.length, assunto: i.assunto || '', cliente: i.cliente || '' };
            }).sort((a, b) => b.seg - a.seg);

            return `<div class="wn-bres">
                <div class="wn-bres-topo">
                    <div class="wn-bres-tit">Pesquisa: "${escaparHTML(termo)}"
                        <span class="wn-bres-sub">${linhas.length} tickets encontrados. Clique em um para ver o detalhe.</span></div>
                    ${fecharBtn}
                </div>
                <div class="wn-scroll4"><table>
                    <thead><tr><th>Ticket</th><th>Cliente</th><th class="num">Apont.</th><th class="num">Total</th></tr></thead>
                    <tbody>${linhas.map(l => `
                        <tr class="wn-bres-item" data-busca-ticket="${escaparHTML(l.tk)}">
                            <td>#${escaparHTML(l.tk)}${l.assunto ? `<span class="wn-rel-assunto">${escaparHTML(l.assunto)}</span>` : ''}</td>
                            <td>${escaparHTML(l.cliente || '—')}</td>
                            <td class="num">${l.qtd}</td>
                            <td class="num">${formatar(l.seg)}</td>
                        </tr>`).join('')}
                    </tbody>
                </table></div>
            </div>`;
        }

        // detalhe de um ticket
        const regs = todos
            .filter(r => String(r.ticket) === exato)
            .sort((a, b) => (b.data + (b.hora || '')).localeCompare(a.data + (a.hora || '')));
        const total = regs.reduce((a, r) => a + Number(r.segundos || 0), 0);
        const dias = new Set(regs.map(r => r.data)).size;
        const noPeriodo = regs
            .filter(r => r.data >= inicioPeriodo && r.data <= fimPeriodo)
            .reduce((a, r) => a + Number(r.segundos || 0), 0);
        const primeiro = regs[regs.length - 1];
        const ultimo = regs[0];
        const i = infos.get(exato) || {};
        const sub = [i.assunto, i.cliente].filter(Boolean).map(escaparHTML).join(' · ');

        return `<div class="wn-bres">
            <div class="wn-bres-topo">
                <div class="wn-bres-tit">Resultado da pesquisa
                    <strong>${linkTicket(exato)}</strong>
                    ${sub ? `<span class="wn-bres-sub">${sub}</span>` : ''}
                </div>
                ${fecharBtn}
            </div>
            <div class="wn-rel-cards">
                <div class="wn-rel-card"><span>Total apontado</span><strong>${formatar(total)}</strong></div>
                <div class="wn-rel-card"><span>Apontamentos</span><strong>${regs.length}</strong></div>
                <div class="wn-rel-card"><span>Dias com apontamento</span><strong>${dias}</strong></div>
                <div class="wn-rel-card"><span>Primeiro / último</span><strong style="font-size:12px;line-height:22px">${dataBR(primeiro.data).slice(0, 5)} → ${dataBR(ultimo.data)}</strong></div>
            </div>
            <p class="wn-bres-periodo">No período exibido (${escaparHTML(rotuloPeriodo(relEstado.tipo, inicioPeriodo, fimPeriodo))}): <b>${formatar(noPeriodo)}</b></p>
            <div class="wn-scroll4"><table>
                <thead><tr><th>Data</th><th>Hora</th><th>Origem</th><th class="num">Duração</th></tr></thead>
                <tbody>${regs.map(r => `
                    <tr>
                        <td>${DIAS_SEMANA[paraData(r.data).getUTCDay()]}, ${dataBR(r.data)}</td>
                        <td>${escaparHTML(r.hora || '—')}</td>
                        <td>${escaparHTML(r.origem || 'enviar tempo')}</td>
                        <td class="num">${escaparHTML(r.duracao)}</td>
                    </tr>`).join('')}
                </tbody>
            </table></div>
        </div>`;
    }

    function configurarBusca(root) {
        const input = root.querySelector('.wn-rel-busca-input');
        const limpar = root.querySelector('.wn-rel-busca-limpar');
        let timer;

        const aplicar = valor => {
            relBusca.termo = valor;
            input.value = valor;
            limpar.hidden = !valor;
            renderizarRelatorio(root);
            root.querySelector('.wn-rel-body').scrollTop = 0;
        };

        input.addEventListener('input', () => {
            limpar.hidden = !input.value;
            clearTimeout(timer);
            timer = setTimeout(() => aplicar(input.value), 250);
        });

        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                clearTimeout(timer);
                aplicar(input.value);
            } else if (e.key === 'Escape' && input.value) {
                e.stopPropagation(); // Esc limpa a pesquisa em vez de fechar o relatório
                clearTimeout(timer);
                aplicar('');
            }
        });

        limpar.addEventListener('click', () => { aplicar(''); input.focus(); });

        root.querySelector('.wn-rel-body').addEventListener('click', e => {
            const item = e.target.closest('[data-busca-ticket]');
            if (item && !e.target.closest('a')) { aplicar(item.dataset.buscaTicket); return; }
            if (e.target.closest('[data-busca-limpar]')) aplicar('');
        });
    }

    function configurarRelatorio(root) {
        const overlay = root.querySelector('.wn-rel-overlay');

        const abrir = () => {
            relEstado.ref = relEstado.ref || dataBrasilia();
            overlay.classList.add('aberto');
            renderizarRelatorio(root);
        };
        const fechar = () => {
            fecharCalendario(root);
            overlay.classList.remove('aberto');
        };

        root.querySelector('.wn-relatorio').addEventListener('click', abrir);
        root.querySelector('.wn-rel-fechar').addEventListener('click', fechar);
        overlay.addEventListener('click', e => { if (e.target === overlay) fechar(); });
        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape' || !overlay.classList.contains('aberto')) return;
            if (calendarioAberto(root)) fecharCalendario(root);
            else fechar();
        });

        root.querySelectorAll('.wn-rel-tabs button').forEach(b =>
            b.addEventListener('click', () => {
                relEstado.tipo = b.dataset.tipo;
                renderizarRelatorio(root);
            })
        );

        root.querySelector('.wn-rel-ant').addEventListener('click', () => {
            relEstado.ref = deslocar(relEstado.tipo, relEstado.ref, -1);
            renderizarRelatorio(root);
        });
        root.querySelector('.wn-rel-prox').addEventListener('click', () => {
            relEstado.ref = deslocar(relEstado.tipo, relEstado.ref, 1);
            renderizarRelatorio(root);
        });
        root.querySelector('.wn-rel-hoje').addEventListener('click', () => {
            relEstado.ref = dataBrasilia();
            renderizarRelatorio(root);
        });
        root.querySelector('.wn-rel-csv').addEventListener('click', exportarCSV);
        configurarBusca(root);
        root.querySelector('.wn-rel-zendesk').addEventListener('click', () => {
            fecharCalendario(root);
            zAbrir(root);
        });
        configurarCalendario(root);
        root.querySelector('.wn-rel-body').addEventListener('click', e => {
            const b = e.target.closest('.wn-rel-del');
            if (!b) return;
            removerApontamento(b.dataset.id);
            atualizarPainel();
            renderizarRelatorio(root);
        });
    }

    function relatorioAberto() {
        const o = document.querySelector(`#${ROOT_ID} .wn-rel-overlay`);
        return o && o.classList.contains('aberto');
    }

    // =========================================================
    // MODO ZENDESK (relatório analítico estilo Zendesk Explore + PDF)
    // =========================================================

    const Z_CORES = ['#78a300', '#17494d', '#30aabc', '#1f73b7', '#ed961c', '#c2c8cc'];
    const Z_DIAS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

    const zEstado = { inicio: null, fim: null, preset: 'mes', ticket: '', cliente: '', aba: 'geral', ordem: { campo: 'data', asc: false } };

    function zPresets() {
        const hoje = dataBrasilia();
        return {
            hoje: { nome: 'Hoje', faixa: [hoje, hoje] },
            semana: { nome: 'Esta semana', faixa: intervalo('semana', hoje) },
            mes: { nome: 'Este mês', faixa: intervalo('mes', hoje) },
            d7: { nome: 'Últimos 7 dias', faixa: [somarDias(hoje, -6), hoje] },
            d30: { nome: 'Últimos 30 dias', faixa: [somarDias(hoje, -29), hoje] },
            custom: { nome: 'Personalizado', faixa: null }
        };
    }

    function zCurto(s) {
        if (s <= 0) return '0';
        if (s < 3600) return `${Math.round(s / 60)}min`;
        const h = s / 3600;
        return `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')}h`;
    }

    function zPasso(max) {
        const passos = [60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 14400, 21600, 28800, 36000, 43200, 72000, 144000, 288000];
        return passos.find(p => p * 5 >= max) || Math.ceil(max / 5 / 3600) * 3600;
    }

    const SEM_CLIENTE = 'Sem cliente identificado';

    function zCliente(r, infos) {
        const i = infos.get(String(r.ticket)) || {};
        return i.cliente || r.cliente || SEM_CLIENTE;
    }

    function zDoPeriodo() {
        return registros().filter(r => r.data >= zEstado.inicio && r.data <= zEstado.fim);
    }

    function zDados() {
        const infos = infoPorTicket();
        return zDoPeriodo()
            .filter(r => !zEstado.cliente || zCliente(r, infos) === zEstado.cliente)
            .filter(r => !zEstado.ticket || String(r.ticket) === zEstado.ticket);
    }

    function zTicketsDoPeriodo() {
        const infos = infoPorTicket();
        const set = new Set(zDoPeriodo()
            .filter(r => !zEstado.cliente || zCliente(r, infos) === zEstado.cliente)
            .map(r => String(r.ticket)));
        return [...set].sort();
    }

    function zClientesDoPeriodo() {
        const infos = infoPorTicket();
        return [...new Set(zDoPeriodo().map(r => zCliente(r, infos)))].sort((a, b) => a.localeCompare(b));
    }

    // ---------- Gráficos (SVG puro, sem bibliotecas externas) ----------

    function zEixoY(max, W, mt, ih, ml, mr) {
        const passo = zPasso(max);
        const topo = Math.max(passo, Math.ceil(max / passo) * passo);
        let g = '';
        for (let v = 0; v <= topo; v += passo) {
            const y = mt + ih - (v / topo) * ih;
            g += `<line x1="${ml}" x2="${W - mr}" y1="${y}" y2="${y}" class="z-grid"/>`;
            g += `<text x="${ml - 6}" y="${y + 3.5}" class="z-ylab">${zCurto(v)}</text>`;
        }
        return { g, topo };
    }

    function zBarras(rotulos, valores, cor, dicas, W = 600) {
        const H = 230, ml = 46, mr = 6, mt = 10, mb = 24;
        const iw = W - ml - mr, ih = H - mt - mb;
        const { g, topo } = zEixoY(Math.max(0, ...valores), W, mt, ih, ml, mr);
        const bw = iw / valores.length;
        let barras = '';
        valores.forEach((v, i) => {
            const bh = (v / topo) * ih;
            const x = ml + i * bw + bw * 0.14;
            barras += `<rect class="z-barra" x="${x}" y="${mt + ih - bh}" width="${bw * 0.72}" height="${bh}" fill="${cor}" data-tip="${escaparHTML(dicas[i])}"/>`;
            barras += `<rect x="${ml + i * bw}" y="${mt}" width="${bw}" height="${ih}" fill="transparent" data-tip="${escaparHTML(dicas[i])}"/>`;
            barras += `<text x="${x + bw * 0.36}" y="${H - 7}" class="z-xlab">${rotulos[i]}</text>`;
        });
        return `<svg viewBox="0 0 ${W} ${H}" class="z-svg">${g}${barras}</svg>`;
    }

    function zArea(datas, valores, cor) {
        const W = 1000, H = 240, ml = 50, mr = 14, mt = 12, mb = 26;
        const iw = W - ml - mr, ih = H - mt - mb;
        const { g, topo } = zEixoY(Math.max(0, ...valores), W, mt, ih, ml, mr);
        const n = datas.length;
        const px = i => ml + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
        const py = v => mt + ih - (v / topo) * ih;

        let linha = `M${px(0)},${py(valores[0])}`;
        for (let i = 1; i < n; i++) {
            const x0 = px(i - 1), x1 = px(i), meio = (x0 + x1) / 2;
            linha += ` C${meio},${py(valores[i - 1])} ${meio},${py(valores[i])} ${x1},${py(valores[i])}`;
        }
        const area = `${linha} L${px(n - 1)},${mt + ih} L${px(0)},${mt + ih} Z`;

        const passoRot = Math.max(1, Math.ceil(n / 10));
        let extras = '';
        datas.forEach((d, i) => {
            const dica = `${dataBR(d)} (${DIAS_SEMANA[paraData(d).getUTCDay()]})\n${formatar(valores[i])}`;
            if (i % passoRot === 0 || i === n - 1) {
                extras += `<text x="${px(i)}" y="${H - 7}" class="z-xlab">${dataBR(d).slice(0, 5)}</text>`;
            }
            if (valores[i] > 0) extras += `<circle cx="${px(i)}" cy="${py(valores[i])}" r="3.5" fill="${cor}" class="z-ponto"/>`;
            const larg = n === 1 ? iw : iw / (n - 1);
            extras += `<rect x="${px(i) - larg / 2}" y="${mt}" width="${larg}" height="${ih}" fill="transparent" data-tip="${escaparHTML(dica)}"/>`;
        });

        return `<svg viewBox="0 0 ${W} ${H}" class="z-svg">
            <defs><linearGradient id="z-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="${cor}" stop-opacity=".45"/>
                <stop offset="1" stop-color="${cor}" stop-opacity=".05"/>
            </linearGradient></defs>
            ${g}
            ${n > 1 ? `<path d="${area}" fill="url(#z-grad)"/><path d="${linha}" fill="none" stroke="${cor}" stroke-width="2.5"/>` : ''}
            ${extras}
        </svg>`;
    }

    function zRosca(fatias, total) {
        const r = 70, C = 2 * Math.PI * r;
        let inicio = 0, arcos = '';
        fatias.forEach((f, i) => {
            const len = total ? (f.seg / total) * C : 0;
            const dica = `${f.nome}\n${formatar(f.seg)} · ${percentual(f.seg, total)}`;
            arcos += `<circle cx="100" cy="100" r="${r}" fill="none" stroke="${Z_CORES[i]}" stroke-width="30"
                stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-inicio}" transform="rotate(-90 100 100)"
                class="z-fatia" data-tip="${escaparHTML(dica)}" ${f.ticket ? `data-z-ticket="${escaparHTML(f.ticket)}"` : ''}/>`;
            inicio += len;
        });
        const legenda = fatias.map((f, i) => `
            <div class="z-leg ${f.ticket ? 'z-clicavel' : ''}" ${f.ticket ? `data-z-ticket="${escaparHTML(f.ticket)}"` : ''}>
                <i style="background:${Z_CORES[i]}"></i><span>${escaparHTML(f.nome)}</span><b>${percentual(f.seg, total)}</b>
            </div>`).join('');
        return `<div class="z-rosca">
            <svg viewBox="0 0 200 200" class="z-rosca-svg">${arcos}
                <text x="100" y="96" class="z-rosca-v">${zCurto(total)}</text>
                <text x="100" y="116" class="z-rosca-l">total</text>
            </svg>
            <div class="z-legenda">${legenda}</div>
        </div>`;
    }

    // ---------- Renderização ----------

    function zRenderizar() {
        const z = document.querySelector(`#${ROOT_ID} .wn-z`);
        if (!z) return;

        const presets = zPresets();
        z.querySelector('[data-z-preset]').value = zEstado.preset;
        z.querySelector('[data-z-de]').value = zEstado.inicio;
        z.querySelector('[data-z-ate]').value = zEstado.fim;

        const clientes = zClientesDoPeriodo();
        if (zEstado.cliente && !clientes.includes(zEstado.cliente)) clientes.unshift(zEstado.cliente);
        z.querySelector('[data-z-filtro-cliente]').innerHTML =
            `<option value="">Todos os clientes</option>` +
            clientes.map(c => `<option value="${escaparHTML(c)}" ${c === zEstado.cliente ? 'selected' : ''}>${escaparHTML(c)}</option>`).join('');

        const tickets = zTicketsDoPeriodo();
        if (zEstado.ticket && !tickets.includes(zEstado.ticket)) tickets.unshift(zEstado.ticket);
        z.querySelector('[data-z-filtro-ticket]').innerHTML =
            `<option value="">Todos os tickets</option>` +
            tickets.map(t => `<option value="${escaparHTML(t)}" ${t === zEstado.ticket ? 'selected' : ''}>#${escaparHTML(t)}</option>`).join('');

        z.querySelectorAll('.wn-z-tab').forEach(b => b.classList.toggle('sel', b.dataset.zAba === zEstado.aba));

        const nomePreset = presets[zEstado.preset] ? presets[zEstado.preset].nome : 'Personalizado';
        z.querySelector('.wn-z-impresso').textContent =
            `Período: ${dataBR(zEstado.inicio)} a ${dataBR(zEstado.fim)} (${nomePreset})` +
            `${zEstado.cliente ? ` · Cliente: ${zEstado.cliente}` : ''}${zEstado.ticket ? ` · Ticket #${zEstado.ticket}` : ''} · Gerado em ${dataBR(dataBrasilia())} ${horaBrasilia()}`;

        const lista = zDados();
        const alvo = z.querySelector('.wn-z-conteudo');

        if (!lista.length) {
            alvo.innerHTML = '<div class="wn-z-card wn-z-vazio">Nenhum apontamento encontrado para os filtros selecionados.</div>';
            return;
        }

        alvo.innerHTML = zEstado.aba === 'geral' ? zVisaoGeral(lista) : zTabela(lista);
    }

    function zVisaoGeral(lista) {
        const total = lista.reduce((s, r) => s + Number(r.segundos || 0), 0);

        const infos = infoPorTicket();
        const porTicket = new Map();
        const porCliente = new Map();
        const porData = new Map();
        const porHora = Array(24).fill(0);
        const porDia = Array(7).fill(0);

        lista.forEach(r => {
            const seg = Number(r.segundos || 0);
            const t = String(r.ticket);
            const g = porTicket.get(t) || { ticket: t, qtd: 0, seg: 0 };
            g.qtd += 1; g.seg += seg;
            porTicket.set(t, g);
            const c = zCliente(r, infos);
            const gc = porCliente.get(c) || { cliente: c, qtd: 0, seg: 0, tickets: new Set() };
            gc.qtd += 1; gc.seg += seg; gc.tickets.add(t);
            porCliente.set(c, gc);
            porData.set(r.data, (porData.get(r.data) || 0) + seg);
            const h = parseInt(String(r.hora || '').slice(0, 2), 10);
            if (!Number.isNaN(h)) porHora[h] += seg;
            const dow = paraData(r.data).getUTCDay();
            porDia[dow === 0 ? 6 : dow - 1] += seg;
        });

        const tickets = [...porTicket.values()].sort((a, b) => b.seg - a.seg);
        const diasComApont = porData.size;

        const datas = [];
        for (let d = zEstado.inicio; d <= zEstado.fim; d = somarDias(d, 1)) datas.push(d);

        const fatias = tickets.slice(0, 5).map(t => ({ nome: `#${t.ticket}`, seg: t.seg, ticket: t.ticket }));
        const resto = tickets.slice(5).reduce((s, t) => s + t.seg, 0);
        if (resto > 0) fatias.push({ nome: `Outros (${tickets.length - 5})`, seg: resto });

        const maxTicket = tickets[0].seg;
        const top = tickets.slice(0, 10).map(t => `
            <div class="z-hb ${t.ticket === zEstado.ticket ? 'sel' : ''}" data-z-ticket="${escaparHTML(t.ticket)}"
                 data-tip="${escaparHTML(`${rotuloTicket(t.ticket, infos)}\n${t.qtd} apontamento(s) · ${formatar(t.seg)}`)}">
                <span class="z-hb-nome">#${escaparHTML(t.ticket)}${infos.get(t.ticket) && infos.get(t.ticket).assunto ? `<small>${escaparHTML(infos.get(t.ticket).assunto)}</small>` : ''}</span>
                <span class="z-hb-trilho"><i style="width:${Math.max(2, (t.seg / maxTicket) * 100)}%"></i></span>
                <span class="z-hb-v">${formatar(t.seg)}</span>
            </div>`).join('');

        const kpi = (titulo, valor) => `<div class="wn-z-card wn-z-kpi"><h3>${titulo}</h3><div class="v">${valor}</div></div>`;

        return `
            <div class="wn-z-kpis">
                ${kpi('Total apontado', formatar(total))}
                ${kpi('Apontamentos', lista.length)}
                ${kpi('Tickets', tickets.length)}
                ${kpi('Dias com apontamento', diasComApont)}
                ${kpi('Média por dia', formatar(total / diasComApont))}
            </div>

            <div class="wn-z-card wn-z-bloco">
                <h3>Horas apontadas por data</h3>
                <div class="wn-z-corpo">${zArea(datas, datas.map(d => porData.get(d) || 0), '#78a300')}</div>
            </div>

            <div class="wn-z-grid2">
                <div class="wn-z-card">
                    <h3>Horas por hora do envio</h3>
                    <div class="wn-z-corpo">${zBarras(
                        [...Array(24).keys()], porHora, '#78a300',
                        porHora.map((v, h) => `${String(h).padStart(2, '0')}:00 – ${String(h).padStart(2, '0')}:59\n${formatar(v)}`)
                    )}</div>
                </div>
                <div class="wn-z-card">
                    <h3>Horas por dia da semana</h3>
                    <div class="wn-z-corpo">${zBarras(
                        Z_DIAS, porDia, '#17494d',
                        porDia.map((v, i) => `${Z_DIAS[i]}\n${formatar(v)}`), 380
                    )}</div>
                </div>
            </div>

            <div class="wn-z-grid2 inverso">
                <div class="wn-z-card">
                    <h3>Distribuição por ticket</h3>
                    <div class="wn-z-corpo">${zRosca(fatias, total)}</div>
                </div>
                <div class="wn-z-card">
                    <h3>Tickets com mais horas <small class="wn-z-noprint">clique para filtrar</small></h3>
                    <div class="wn-z-corpo">${top}</div>
                </div>
            </div>

            <div class="wn-z-card wn-z-bloco">
                <h3>Horas por cliente <small class="wn-z-noprint">clique para filtrar</small></h3>
                <div class="wn-z-corpo">${zPorCliente([...porCliente.values()].sort((a, b) => b.seg - a.seg), total)}</div>
            </div>`;
    }

    function zPorCliente(lista, total) {
        const max = lista.length ? lista[0].seg : 0;
        return lista.map(c => `
            <div class="z-hb z-hb-cli ${c.cliente === zEstado.cliente ? 'sel' : ''}" data-z-cliente="${escaparHTML(c.cliente)}"
                 data-tip="${escaparHTML(`${c.cliente}\n${c.tickets.size} ticket(s) · ${c.qtd} apontamento(s)\n${formatar(c.seg)} · ${percentual(c.seg, total)}`)}">
                <span class="z-hb-nome">${escaparHTML(c.cliente)}<small>${c.tickets.size} ticket(s) · ${percentual(c.seg, total)}</small></span>
                <span class="z-hb-trilho"><i style="width:${Math.max(2, (c.seg / max) * 100)}%;background:#17494d"></i></span>
                <span class="z-hb-v">${formatar(c.seg)}</span>
            </div>`).join('');
    }

    function zInfo(r, infos) {
        const i = infos.get(String(r.ticket)) || {};
        return { assunto: i.assunto || r.assunto || '', cliente: i.cliente || r.cliente || '' };
    }

    function zTabela(lista) {
        const infos = infoPorTicket();
        const { campo, asc } = zEstado.ordem;
        const chave = r => campo === 'data' ? r.data + (r.hora || '')
            : campo === 'segundos' ? Number(r.segundos || 0)
                : String(r[campo] || '');
        const ordenada = lista.slice().sort((a, b) => {
            const x = chave(a), y = chave(b);
            return (x > y ? 1 : x < y ? -1 : 0) * (asc ? 1 : -1);
        });
        const total = lista.reduce((s, r) => s + Number(r.segundos || 0), 0);
        const th = (c, nome, cls = '') =>
            `<th class="${cls}" data-z-ordem="${c}">${nome}${campo === c ? (asc ? ' ▲' : ' ▼') : ''}</th>`;

        return `
            <div class="wn-z-card">
                <h3>Apontamentos <small>${lista.length} registro(s) · clique no cabeçalho para ordenar</small></h3>
                <table class="wn-z-tabela">
                    <thead><tr>
                        ${th('data', 'Data / hora')}${th('ticket', 'Ticket')}${th('assunto', 'Assunto')}${th('cliente', 'Cliente')}${th('origem', 'Origem')}${th('segundos', 'Duração', 'num')}
                    </tr></thead>
                    <tbody>${ordenada.map(r => `
                        <tr>
                            <td>${dataBR(r.data)} ${escaparHTML(r.hora || '')}</td>
                            <td>${/^\d+$/.test(String(r.ticket)) ? `<a href="/agent/tickets/${r.ticket}" target="_top">#${r.ticket}</a>` : `#${escaparHTML(r.ticket)}`}</td>
                            <td class="z-assunto" title="${escaparHTML(zInfo(r, infos).assunto)}">${escaparHTML(zInfo(r, infos).assunto || '—')}</td>
                            <td>${escaparHTML(zInfo(r, infos).cliente || '—')}</td>
                            <td>${escaparHTML(r.origem || 'enviar tempo')}</td>
                            <td class="num">${escaparHTML(r.duracao)}</td>
                        </tr>`).join('')}
                    </tbody>
                    <tfoot><tr><td colspan="5">Total</td><td class="num">${formatar(total)}</td></tr></tfoot>
                </table>
            </div>`;
    }

    // ---------- Abrir / fechar / eventos ----------

    function zAberto() {
        const z = document.querySelector(`#${ROOT_ID} .wn-z`);
        return !!z && z.classList.contains('aberto');
    }

    function zFechar() {
        const z = document.querySelector(`#${ROOT_ID} .wn-z`);
        if (z) z.classList.remove('aberto');
        document.documentElement.classList.remove('wn-z-ativo');
        const tip = document.querySelector(`#${ROOT_ID} .wn-z-tip`);
        if (tip) tip.style.display = 'none';
    }

    function zAbrir(root) {
        let z = root.querySelector('.wn-z');
        if (!z) z = zCriar(root);

        // começa no mesmo período que está aberto no relatório
        const [ini, fim] = intervalo(relEstado.tipo, relEstado.ref || dataBrasilia());
        zEstado.inicio = ini;
        zEstado.fim = fim;
        const presets = zPresets();
        zEstado.preset = Object.keys(presets).find(k =>
            presets[k].faixa && presets[k].faixa[0] === ini && presets[k].faixa[1] === fim) || 'custom';
        zEstado.ticket = '';
        zEstado.cliente = '';

        z.classList.add('aberto');
        document.documentElement.classList.add('wn-z-ativo');
        zRenderizar();
    }

    function zCriar(root) {
        const z = document.createElement('div');
        z.className = 'wn-z';
        z.setAttribute('role', 'dialog');
        z.setAttribute('aria-label', 'Relatório estilo Zendesk');

        const opcoes = Object.entries(zPresets()).map(([k, p]) => `<option value="${k}">${p.nome}</option>`).join('');

        z.innerHTML = `
            <div class="wn-z-top">
                <div>
                    <div class="wn-z-titulo">Apontamento de Horas - Senior</div>
                    <div class="wn-z-sub">Relatório de horas apontadas</div>
                    <div class="wn-z-impresso"></div>
                </div>
                <div class="wn-z-acoes wn-z-noprint">
                    <button class="z-sec" data-z-voltar>Voltar ao relatório</button>
                    <button class="z-pri" data-z-pdf>Salvar PDF</button>
                </div>
            </div>
            <div class="wn-z-tabs wn-z-noprint">
                <button class="wn-z-tab" data-z-aba="geral">Visão geral</button>
                <button class="wn-z-tab" data-z-aba="lista">Apontamentos</button>
            </div>
            <div class="wn-z-scroll">
                <div class="wn-z-filtros wn-z-noprint">
                    <div class="wn-z-campo"><label>Período</label><select data-z-preset>${opcoes}</select></div>
                    <div class="wn-z-campo"><label>De</label><input type="date" data-z-de></div>
                    <div class="wn-z-campo"><label>Até</label><input type="date" data-z-ate></div>
                    <div class="wn-z-campo"><label>Cliente</label><select data-z-filtro-cliente></select></div>
                    <div class="wn-z-campo"><label>Ticket</label><select data-z-filtro-ticket></select></div>
                </div>
                <div class="wn-z-conteudo"></div>
            </div>
            <div class="wn-z-tip"></div>`;

        root.appendChild(z);

        z.addEventListener('click', e => {
            if (e.target.closest('[data-z-voltar]')) { zFechar(); return; }
            if (e.target.closest('[data-z-pdf]')) { zImprimir(); return; }

            const aba = e.target.closest('[data-z-aba]');
            if (aba) { zEstado.aba = aba.dataset.zAba; zRenderizar(); z.querySelector('.wn-z-scroll').scrollTop = 0; return; }

            const ord = e.target.closest('[data-z-ordem]');
            if (ord) {
                const c = ord.dataset.zOrdem;
                zEstado.ordem = { campo: c, asc: zEstado.ordem.campo === c ? !zEstado.ordem.asc : c !== 'data' && c !== 'segundos' };
                zRenderizar();
                return;
            }

            const cl = e.target.closest('[data-z-cliente]');
            if (cl) {
                zEstado.cliente = zEstado.cliente === cl.dataset.zCliente ? '' : cl.dataset.zCliente;
                zEstado.ticket = '';
                zRenderizar();
                return;
            }

            const tk = e.target.closest('[data-z-ticket]');
            if (tk) {
                zEstado.ticket = zEstado.ticket === tk.dataset.zTicket ? '' : tk.dataset.zTicket;
                zRenderizar();
            }
        });

        z.addEventListener('change', e => {
            const alvo = e.target;
            if (alvo.matches('[data-z-preset]')) {
                zEstado.preset = alvo.value;
                const p = zPresets()[alvo.value];
                if (p && p.faixa) [zEstado.inicio, zEstado.fim] = p.faixa;
            } else if (alvo.matches('[data-z-de],[data-z-ate]')) {
                const de = z.querySelector('[data-z-de]').value;
                const ate = z.querySelector('[data-z-ate]').value;
                if (!de || !ate) return;
                zEstado.inicio = de <= ate ? de : ate;
                zEstado.fim = de <= ate ? ate : de;
                zEstado.preset = 'custom';
            } else if (alvo.matches('[data-z-filtro-cliente]')) {
                zEstado.cliente = alvo.value;
                zEstado.ticket = '';
            } else if (alvo.matches('[data-z-filtro-ticket]')) {
                zEstado.ticket = alvo.value;
            } else {
                return;
            }
            zRenderizar();
        });

        // Tooltip
        const tip = z.querySelector('.wn-z-tip');
        z.addEventListener('mousemove', e => {
            const el = e.target.closest('[data-tip]');
            if (!el) { tip.style.display = 'none'; return; }
            tip.textContent = el.getAttribute('data-tip');
            tip.style.display = 'block';
            const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
            const y = Math.min(e.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
            tip.style.left = `${x}px`;
            tip.style.top = `${y}px`;
        });
        z.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
        z.querySelector('.wn-z-scroll').addEventListener('scroll', () => { tip.style.display = 'none'; }, { passive: true });

        // Esc fecha o Modo Zendesk antes do relatório
        window.addEventListener('keydown', e => {
            if (e.key === 'Escape' && zAberto()) {
                e.stopPropagation();
                zFechar();
            }
        }, true);

        return z;
    }

    // Imprime num documento separado (iframe), longe do CSS do Zendesk,
    // para o relatório sair completo em quantas páginas forem necessárias.
    function zImprimir() {
        const z = document.querySelector(`#${ROOT_ID} .wn-z`);
        if (!z) return;

        const tip = z.querySelector('.wn-z-tip');
        if (tip) tip.style.display = 'none';

        const titulo = `Apontamento de Horas - ${dataBR(zEstado.inicio)} a ${dataBR(zEstado.fim)}`.replace(/\//g, '-');

        const cssExtra = `
            html,body{margin:0;padding:0;background:#fff;height:auto;overflow:visible}
            #${ROOT_ID}{position:static;left:auto;top:auto}
            #${ROOT_ID} .wn-z{position:static;inset:auto;display:block;overflow:visible;box-shadow:none;border-radius:0;background:#fff}
            #${ROOT_ID} .wn-z-scroll{overflow:visible}
            #${ROOT_ID} .wn-z-noprint,#${ROOT_ID} .wn-z-tip{display:none}
            #${ROOT_ID} .wn-z-impresso{display:block}
            @page{size:A4 landscape;margin:10mm}
        `;

        const html = `<!DOCTYPE html><html lang="pt-BR" class="wn-z-ativo"><head><meta charset="utf-8">
            <title>${escaparHTML(titulo)}</title>
            <style>${CSS}${cssExtra}</style></head>
            <body><div id="${ROOT_ID}"><div class="wn-z aberto">${z.innerHTML}</div></div></body></html>`;

        const frame = document.createElement('iframe');
        frame.setAttribute('aria-hidden', 'true');
        frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1100px;height:800px;border:0;opacity:0;pointer-events:none;';
        document.body.appendChild(frame);

        const doc = frame.contentDocument;
        doc.open();
        doc.write(html);
        doc.close();

        let removido = false;
        const remover = () => {
            if (removido) return;
            removido = true;
            setTimeout(() => frame.remove(), 500);
        };

        setTimeout(() => {
            try {
                frame.contentWindow.addEventListener('afterprint', remover);
                frame.contentWindow.focus();
                frame.contentWindow.print();
            } catch (e) {
                console.error('[WN Horas] Falha ao imprimir:', e);
                remover();
            }
            setTimeout(remover, 120000); // garantia
        }, 300);
    }

    // =========================================================
    // BACKUP / RESTAURAÇÃO
    // =========================================================

    function fazerBackup() {
        const lista = registros();
        if (!lista.length) {
            alert('Ainda não há apontamentos para salvar.');
            return;
        }

        const conteudo = {
            app: 'Senior - Controle Diário de Horas',
            formato: 1,
            exportadoEm: new Date().toISOString(),
            total: lista.length,
            registros: lista
        };

        const blob = new Blob([JSON.stringify(conteudo, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `backup-horas-${dataBrasilia()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        GM_setValue(BACKUP_KEY, dataBrasilia());
        atualizarPainel();
    }

    function registroValido(r) {
        return r && typeof r === 'object' &&
            /^\d{4}-\d{2}-\d{2}$/.test(String(r.data || '')) &&
            Number(r.segundos) > 0 &&
            r.ticket !== undefined && r.ticket !== null && String(r.ticket) !== '';
    }

    function restaurarBackup(arquivo) {
        const leitor = new FileReader();

        leitor.onload = () => {
            let dados;
            try {
                dados = JSON.parse(String(leitor.result || ''));
            } catch (_) {
                alert('Arquivo inválido: não é um backup .json do Controle de Horas.');
                return;
            }

            const importados = Array.isArray(dados) ? dados : (dados && Array.isArray(dados.registros) ? dados.registros : null);
            if (!importados) {
                alert('Arquivo inválido: não encontrei a lista de apontamentos.');
                return;
            }

            const validos = importados.filter(registroValido);
            const atuais = registros();
            const ids = new Set(atuais.map(r => r.id));
            const sessoes = new Set(atuais.map(r => r.sessaoId).filter(Boolean));

            const novos = validos.filter(r => !ids.has(r.id) && !(r.sessaoId && sessoes.has(r.sessaoId)));
            const repetidos = validos.length - novos.length;
            const invalidos = importados.length - validos.length;

            if (!novos.length) {
                alert(`Nada para importar: os ${validos.length} apontamento(s) do arquivo já estão no controle.` +
                    (invalidos ? `\n${invalidos} linha(s) inválida(s) foram ignoradas.` : ''));
                return;
            }

            const ok = confirm(
                `Restaurar backup "${arquivo.name}"?\n\n` +
                `• ${novos.length} apontamento(s) novo(s) serão adicionados\n` +
                `• ${repetidos} já existem e serão mantidos como estão` +
                (invalidos ? `\n• ${invalidos} linha(s) inválida(s) serão ignoradas` : '') +
                `\n\nNenhum apontamento atual será apagado.`
            );
            if (!ok) return;

            const resultado = atuais.concat(novos.map(r => ({
                ...r,
                id: r.id || novoId(),
                duracao: r.duracao || formatar(r.segundos),
                segundos: Number(r.segundos)
            }))).sort((a, b) => (a.data + (a.hora || '')).localeCompare(b.data + (b.hora || '')));

            salvar(resultado);
            atualizarPainel();
            alert(`Backup restaurado: ${novos.length} apontamento(s) adicionado(s).`);
        };

        leitor.onerror = () => alert('Não foi possível ler o arquivo.');
        leitor.readAsText(arquivo);
    }

    function atualizarLembreteBackup(root) {
        const el = root.querySelector('.wn-lembrete-backup');
        if (!el) return;

        const lista = registros();
        if (!BACKUP_LEMBRETE_DIAS || !lista.length) {
            el.hidden = true;
            return;
        }

        const ultimo = GM_getValue(BACKUP_KEY, null);
        // sem backup ainda: conta a partir do primeiro apontamento guardado
        const base = ultimo || lista.map(r => r.data).sort()[0];
        const dias = Math.round((paraData(dataBrasilia()) - paraData(base)) / 86400000);

        if (dias < BACKUP_LEMBRETE_DIAS) {
            el.hidden = true;
            return;
        }

        el.hidden = false;
        el.textContent = ultimo
            ? `⚠ Último backup há ${dias} dias. Clique aqui para salvar um backup agora.`
            : `⚠ Você ainda não fez backup dos apontamentos. Clique aqui para salvar agora.`;
    }

    // =========================================================
    // ATUALIZAÇÃO PELO GITHUB
    // =========================================================
    // Um userscript não consegue trocar o próprio código sozinho. O botão
    // consulta a versão publicada no GitHub e, se houver uma mais nova, abre
    // o link do script: o Tampermonkey mostra a tela "Atualizar" e substitui
    // o código deste mesmo script (os apontamentos continuam no armazenamento).

    function versaoInstalada() {
        try {
            return GM_info.script.version;
        } catch (_) {
            return '0';
        }
    }

    function compararVersao(a, b) {
        const pa = String(a).split(/[.-]/).map(n => parseInt(n, 10) || 0);
        const pb = String(b).split(/[.-]/).map(n => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const d = (pa[i] || 0) - (pb[i] || 0);
            if (d) return d > 0 ? 1 : -1;
        }
        return 0;
    }

    function buscarVersaoRemota() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `${URL_SCRIPT}?t=${Date.now()}`, // evita cache
                headers: { 'Cache-Control': 'no-cache' },
                timeout: 15000,
                onload: r => {
                    if (r.status !== 200) return reject(new Error(`GitHub respondeu ${r.status}`));
                    const m = String(r.responseText || '').match(/^\/\/\s*@version\s+(\S+)/m);
                    return m ? resolve(m[1]) : reject(new Error('versão não encontrada no arquivo'));
                },
                onerror: () => reject(new Error('sem conexão com o GitHub')),
                ontimeout: () => reject(new Error('o GitHub demorou para responder'))
            });
        });
    }

    function mostrarUpdate(html, tipo = '') {
        const el = document.querySelector(`#${ROOT_ID} .wn-update`);
        if (!el) return;
        el.className = `wn-update ${tipo}`;
        el.innerHTML = html;
        el.hidden = false;
    }

    async function verificarAtualizacao(manual) {
        const root = document.getElementById(ROOT_ID);
        if (!root) return;
        const botao = root.querySelector('.wn-atualizacao');
        const atual = versaoInstalada();

        botao.classList.add('girando');
        if (manual) mostrarUpdate('Verificando a versão publicada no GitHub…');

        try {
            const remota = await buscarVersaoRemota();
            GM_setValue(UPDATE_KEY, Date.now());

            if (compararVersao(remota, atual) > 0) {
                botao.classList.add('tem-nova');
                botao.title = `Nova versão disponível: v${remota}`;
                mostrarUpdate(`
                    <strong>Nova versão disponível: v${escaparHTML(remota)}</strong> (instalada: v${escaparHTML(atual)})
                    <div class="wn-update-acoes">
                        <button data-wn-instalar>Atualizar agora</button>
                        <button class="sec" data-wn-fechar-update>Depois</button>
                    </div>`, 'nova');
            } else {
                botao.classList.remove('tem-nova');
                botao.title = 'Verificar atualização no GitHub';
                if (manual) {
                    mostrarUpdate(`✓ Você já está na versão mais recente (v${escaparHTML(atual)}).`);
                    setTimeout(() => {
                        const el = root.querySelector('.wn-update');
                        if (el && !el.classList.contains('nova')) el.hidden = true;
                    }, 5000);
                }
            }
        } catch (e) {
            log('Falha ao verificar atualização:', e.message);
            if (manual) mostrarUpdate(`Não foi possível verificar: ${escaparHTML(e.message)}.`, 'erro');
        } finally {
            botao.classList.remove('girando');
        }
    }

    function instalarAtualizacao() {
        const url = `${URL_SCRIPT}?t=${Date.now()}`;
        try {
            GM_openInTab(url, { active: true, insert: true });
        } catch (_) {
            window.open(url, '_blank');
        }
        mostrarUpdate(`
            Abri a tela do Tampermonkey em outra aba.<br>
            1) Clique em <b>Atualizar</b> nessa aba;<br>
            2) Volte aqui e recarregue o Zendesk (F5).
            <div class="wn-update-acoes"><button class="sec" data-wn-fechar-update>OK</button></div>`, 'nova');
    }

    function verificacaoAutomatica() {
        if (!UPDATE_INTERVALO_HORAS) return;
        const ultima = Number(GM_getValue(UPDATE_KEY, 0)) || 0;
        if (Date.now() - ultima >= UPDATE_INTERVALO_HORAS * 3600000) {
            verificarAtualizacao(false);
        }
    }

    // =========================================================
    // META DIÁRIA - aviso quando o total do dia passa da meta
    // =========================================================

    function totalHoje() {
        const hoje = dataBrasilia();
        return registros()
            .filter(r => r.data === hoje)
            .reduce((s, r) => s + Number(r.segundos || 0), 0);
    }

    function verificarMeta() {
        const metaSeg = Math.round(META_DIARIA_HORAS * 3600);
        if (!metaSeg) return;

        const hoje = dataBrasilia();
        const total = totalHoje();
        const avisado = GM_getValue(META_KEY, null) === hoje;

        if (total < metaSeg) {
            // caiu abaixo da meta (ex.: removeu um apontamento): pode avisar de novo
            if (avisado) GM_setValue(META_KEY, null);
            return;
        }

        if (avisado) return;
        GM_setValue(META_KEY, hoje); // marca primeiro: outras abas não repetem o aviso
        mostrarAvisoMeta(total);
    }

    function mostrarAvisoMeta(total) {
        const root = document.getElementById(ROOT_ID);
        if (!root) return;

        const antigo = root.querySelector('.wn-meta');
        if (antigo) antigo.remove();

        const meta = Number.isInteger(META_DIARIA_HORAS)
            ? `${META_DIARIA_HORAS}h`
            : formatar(META_DIARIA_HORAS * 3600);

        const aviso = document.createElement('div');
        aviso.className = 'wn-meta';
        aviso.setAttribute('role', 'status');
        aviso.setAttribute('aria-live', 'polite');
        aviso.innerHTML = `
            <div class="wn-meta-icone"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></div>
            <div class="wn-meta-txt">
                <strong>Objetivo do dia atingido!</strong>
                <span>Você já tem <b>${formatar(total)}</b> apontadas hoje (meta: ${meta}). Os apontamentos continuam sendo registrados normalmente.</span>
            </div>
            <button class="wn-meta-x" aria-label="Fechar aviso">×</button>
            <div class="wn-meta-barra" style="animation-duration:${META_AVISO_SEGUNDOS}s"></div>`;

        root.appendChild(aviso);

        let timer;
        const fechar = () => {
            clearTimeout(timer);
            aviso.classList.add('saindo');
            setTimeout(() => aviso.remove(), 300);
        };
        const agendar = ms => { timer = setTimeout(fechar, ms); };

        aviso.querySelector('.wn-meta-x').addEventListener('click', fechar);
        // pausa enquanto o mouse estiver em cima
        aviso.addEventListener('mouseenter', () => {
            clearTimeout(timer);
            aviso.querySelector('.wn-meta-barra').style.animationPlayState = 'paused';
        });
        aviso.addEventListener('mouseleave', () => {
            aviso.querySelector('.wn-meta-barra').style.animationPlayState = 'running';
            agendar(4000);
        });
        agendar(META_AVISO_SEGUNDOS * 1000);

        log('Meta diária atingida:', formatar(total));
    }

    // =========================================================
    // INIT
    // =========================================================

    criarPainel();
    setTimeout(verificarMeta, 1500); // cobre o caso de a meta ter sido batida com a página recarregando
    setTimeout(verificacaoAutomatica, 5000); // procura versão nova em segundo plano

    if (document.body) {
        new MutationObserver(() => {
            if (!document.getElementById(ROOT_ID)) requestAnimationFrame(criarPainel);
        }).observe(document.body, { childList: true });
    }

    setInterval(() => {
        const root = document.getElementById(ROOT_ID);
        if (!root) return;
        root.querySelector('.wn-clock').textContent = horaBrasilia();
        atualizarTicketAtual(root);
        atualizarStatus(root);
    }, 1000);

    try {
        GM_addValueChangeListener(STORAGE_KEY, () => {
            atualizarPainel();
            verificarMeta();
            const root = document.getElementById(ROOT_ID);
            if (root && relatorioAberto()) renderizarRelatorio(root);
            if (zAberto()) zRenderizar();
        });
    } catch (_) {}

})();
