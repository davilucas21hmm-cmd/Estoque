/* Contas (usuário + senha) e dados na nuvem com Firebase.
   COLE AQUI a configuração do SEU projeto (Console do Firebase > Configurações do projeto > Seus apps). */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCesfmbpQ7LdmI_7AupWa9B6TbcNZX9eoc",
  authDomain: "meuestoque-aa1a1.firebaseapp.com",
  projectId: "meuestoque-aa1a1",
  appId: "1:295054424891:web:658a917abc63370490151e"
};

const Conta = (function () {
  const ATIVO = !!(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);
  const SESSAO = 'estoque_sessao';
  const V = '12.15.0';
  let sessao = null;
  try { sessao = JSON.parse(sessionStorage.getItem(SESSAO) || localStorage.getItem(SESSAO) || 'null'); } catch (e) {}
  if (sessao && sessao.uid && !ATIVO) sessao = null;
  const logado = !!(sessao && sessao.uid);

  /* "Lembrar de mim" marcado: fica salvo no aparelho. Desmarcado: vale só até fechar o site. */
  function salvarSessao(s, lembrar) {
    sessao = s;
    localStorage.removeItem(SESSAO); sessionStorage.removeItem(SESSAO);
    (lembrar ? localStorage : sessionStorage).setItem(SESSAO, JSON.stringify(s));
  }

  /* Cada conta tem suas próprias chaves no aparelho */
  const chave = k => logado ? sessao.uid + ':' + k : k;
  const store = {
    getItem: k => localStorage.getItem(chave(k)),
    setItem: (k, v) => localStorage.setItem(chave(k), v),
    removeItem: k => localStorage.removeItem(chave(k))
  };

  let carregando = null;
  function script(src) {
    return new Promise((ok, erro) => {
      const s = document.createElement('script');
      s.src = src; s.crossOrigin = 'anonymous'; s.onload = ok;
      s.onerror = () => { s.remove(); erro(new Error('sem-rede')); };
      document.head.appendChild(s);
    });
  }
  function firebasePronto() {
    if (!carregando) {
      const base = 'https://www.gstatic.com/firebasejs/' + V + '/firebase-';
      carregando = script(base + 'app-compat.js')
        .then(() => Promise.all([script(base + 'auth-compat.js'), script(base + 'firestore-compat.js')]))
        .then(() => { if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG); return firebase; })
        .catch(e => { carregando = null; throw e; });
    }
    return carregando;
  }

  const usuarioAtual = () => new Promise(ok => {
    const parar = firebase.auth().onAuthStateChanged(u => { parar(); ok(u); });
  });
  /* O Firebase pede um e-mail; criamos um interno a partir do usuário. Nada é enviado. */
  const emailDe = u => u.includes('@') ? u : u + '@' + FIREBASE_CONFIG.projectId + '.firebaseapp.com';
  const semConta = lembrar => salvarSessao({ convidado: true }, lembrar);
  async function entrar(usuario, senha, criar, lembrar) {
    await firebasePronto();
    const a = firebase.auth();
    await a.setPersistence(lembrar ? 'local' : 'session');
    const r = await a[criar ? 'createUserWithEmailAndPassword' : 'signInWithEmailAndPassword'](emailDe(usuario), senha);
    salvarSessao({ uid: r.user.uid, usuario: usuario.split('@')[0] }, lembrar);
  }
  const irLogin = () => { localStorage.removeItem(SESSAO); sessionStorage.removeItem(SESSAO); location.replace('login.html'); };

  /* ---------- sincronização ---------- */
  let app = null, fila = Promise.resolve(), timer = null, mudancas = 0;
  const pend = () => !!store.getItem('nuvem_pend');
  const rev = () => store.getItem('nuvem_rev') || '';
  /* ---------- acesso liberado pelo administrador ---------- */
  let tela = null;
  const meuDoc = colecao => firebase.firestore().collection(colecao).doc(sessao.uid);
  function trancar(bloqueada) {
    store.setItem('sem_acesso', bloqueada ? 'b' : 'e');
    if (tela) tela.remove();
    tela = document.createElement('div');
    tela.id = 'trava';
    tela.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#050818;color:#f3f6ff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;text-align:center';
    const titulo = document.createElement('h2'), texto = document.createElement('p');
    titulo.textContent = bloqueada ? 'Acesso bloqueado' : 'Aguardando liberação';
    texto.textContent = bloqueada ? 'O administrador bloqueou esta conta.' : 'Sua conta “' + sessao.usuario + '” foi criada. Peça ao administrador para liberar o acesso.';
    tela.append(titulo, texto);
    const botao = (nome, fn) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = nome; b.onclick = fn; b.style.cssText = 'width:100%;max-width:300px';
      tela.appendChild(b);
    };
    botao('Tentar de novo', () => location.reload());
    botao('Sair da conta', async () => {
      try { await firebasePronto(); await firebase.auth().signOut(); irLogin(); }
      catch (e) { texto.textContent = 'Para sair é preciso estar com internet.'; }
    });
    document.body.appendChild(tela);
  }
  function destrancar() {
    store.removeItem('sem_acesso');
    if (tela) { tela.remove(); tela = null; }
  }
  async function semPermissao() {
    let bloqueada = false;
    try { const d = await meuDoc('acesso').get({ source: 'server' }); bloqueada = d.exists && d.data().liberado === false; } catch (e) {}
    trancar(bloqueada);
  }
  function registrarPerfil(u) {
    meuDoc('perfis').set({
      usuario: sessao.usuario,
      criado: (u.metadata && u.metadata.creationTime) || '',
      visto: new Date().toISOString()
    }).catch(e => console.warn(e));
  }

  const naFila = fn => (fila = fila.then(fn).catch(e => {
    console.warn(e);
    if (e && e.code === 'permission-denied') return semPermissao();
    app.status('Sem conexão com a nuvem: os dados ficam no aparelho e sobem depois.');
  }));
  const ref = id => firebase.firestore().collection('users').doc(sessao.uid).collection('dados').doc(id);

  /* Texto só em ASCII, para dividir em partes de tamanho seguro (limite de 1 MB por documento) */
  const ascii = s => s.replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const partes = s => s.match(/[\s\S]{1,800000}/g) || [];

  async function enviar() {
    if (!pend()) return;
    const antes = mudancas, lista = partes(ascii(app.pegar())), base = rev();
    const nova = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    try {
      await firebase.firestore().runTransaction(async t => {
        const m = await t.get(ref('meta'));
        if (m.exists && m.data().rev !== base) throw new Error('conflito');
        lista.forEach((p, i) => t.set(ref('p' + i), { t: p }));
        for (let i = lista.length; m.exists && i < m.data().n; i++) t.delete(ref('p' + i));
        t.set(ref('meta'), { rev: nova, n: lista.length, usuario: sessao.usuario });
      });
    } catch (e) {
      if (e.message === 'conflito') { sincronizar(); return; }
      throw e;
    }
    store.setItem('nuvem_rev', nova);
    if (antes === mudancas) { store.removeItem('nuvem_pend'); app.status('Salvo na sua conta.'); }
    else agendar();
  }

  async function baixar() {
    let texto = '', r = '';
    await firebase.firestore().runTransaction(async t => {
      const m = await t.get(ref('meta'));
      const docs = [];
      for (let i = 0; i < m.data().n; i++) docs.push(await t.get(ref('p' + i)));
      texto = docs.map(d => d.data().t).join(''); r = m.data().rev;
    });
    return { dados: JSON.parse(texto), rev: r };
  }

  async function puxar() {
    const m = await ref('meta').get({ source: 'server' });
    destrancar();
    if (!m.exists) {
      if (!app.vazio()) { store.setItem('nuvem_pend', '1'); await enviar(); }
      else app.contaNova();
      return;
    }
    if (m.data().rev === rev()) { await enviar(); return; }
    if (app.ocupado()) return; /* não troca os dados com um formulário aberto */
    const mudouAqui = mudancas, c = await baixar();
    const usarNuvem = () => {
      app.aplicar(c.dados);
      store.setItem('nuvem_rev', c.rev); store.removeItem('nuvem_pend');
      app.status('Dados da sua conta carregados.');
    };
    if (!pend() && mudouAqui === mudancas) { usarNuvem(); return; }
    app.perguntar(usarNuvem, () => { store.setItem('nuvem_rev', c.rev); agendar(); });
  }

  const sincronizar = () => naFila(puxar);
  function agendar() {
    clearTimeout(timer);
    timer = setTimeout(() => naFila(enviar), 1500);
  }
  function mudou() {
    if (!app) return;
    mudancas++; store.setItem('nuvem_pend', '1'); agendar();
  }

  let ligado = false;
  async function conectar() {
    try { await firebasePronto(); }
    catch (e) { app.status('Sem internet: usando os dados salvos no aparelho.'); return; }
    const u = await usuarioAtual();
    if (!u || u.uid !== sessao.uid) { irLogin(); return; }
    ligado = true; registrarPerfil(u); sincronizar();
  }
  function iniciar(opcoes) {
    if (!logado) return;
    app = opcoes;
    if (store.getItem('sem_acesso')) trancar(store.getItem('sem_acesso') === 'b');
    const voltar = () => ligado ? sincronizar() : conectar();
    addEventListener('online', voltar);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') voltar(); });
    conectar();
  }

  async function sair(confirmar) {
    try { await firebasePronto(); }
    catch (e) { confirmar('Para sair da conta é preciso estar com internet.', null, true); return; }
    const fim = async () => { await firebase.auth().signOut(); irLogin(); };
    clearTimeout(timer);
    await Promise.race([naFila(enviar), new Promise(ok => setTimeout(ok, 5000))]);
    if (pend()) confirmar('Há alterações que ainda não subiram para a nuvem. Elas ficam guardadas neste aparelho e sobem no próximo login. Sair mesmo assim?', fim);
    else await fim();
  }

  if (!sessao && !/login\.html$/.test(location.pathname)) location.replace(/admin\.html$/.test(location.pathname) ? 'login.html' : 'inicio.html');

  return { ATIVO, firebasePronto, usuarioAtual, uid: logado ? sessao.uid : '', store, iniciar, mudou, entrar, semConta, sair, irLogin, logado,
           temSessao: !!sessao, usuario: logado ? sessao.usuario : '' };
})();
