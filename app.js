const app = document.getElementById('app');
let vu = {};
try {
  const savedVu = JSON.parse(localStorage.getItem('vu'));
  vu = savedVu && typeof savedVu === 'object' && !Array.isArray(savedVu) ? savedVu : {};
} catch (e) {}

let liste = [5, 3, 7];
let timer;
let examenTimer;
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
let favoris = [];
try {
  const savedFavoris = JSON.parse(localStorage.getItem('favoris'));
  favoris = Array.isArray(savedFavoris) ? savedFavoris : [];
} catch (e) {}

// Study session tracking
let studySession = {
  startTime: null,
  lessonsCompleted: 0,
  quizScore: 0
};

// Streak tracking
let streak = { current: 0, best: 0, lastDate: null };
try {
  streak = JSON.parse(localStorage.getItem('streak')) || streak;
} catch (e) {}

function updateStreak() {
  const today = new Date().toDateString();
  if (streak.lastDate !== today) {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    if (streak.lastDate === yesterday.toDateString()) {
      streak.current++;
    } else if (streak.lastDate !== today) {
      streak.current = 1;
    }
    streak.lastDate = today;
    if (streak.current > streak.best) {
      streak.best = streak.current;
    }
    try {
      localStorage.setItem('streak', JSON.stringify(streak));
    } catch (e) {}
  }
  return streak;
}

const $ = s => app.querySelector(s);

function getStats() {
  const totalLecons = COURS.reduce((acc, c) => acc + c.lecons.length, 0);
  const compris = COURS.reduce((acc, c) => {
    return acc + c.lecons.filter((l, i) => vu[c.id + i]).length;
  }, 0);
  const progression = totalLecons > 0 ? Math.round((compris / totalLecons) * 100) : 0;
  const totalQuiz = COURS.reduce((acc, c) => acc + c.quiz.length, 0);
  return { totalLecons, compris, progression, totalQuiz };
}

function startStudySession() {
  studySession.startTime = Date.now();
  studySession.lessonsCompleted = 0;
  studySession.quizScore = 0;
}

function endStudySession() {
  if (!studySession.startTime) return null;
  const duration = Math.round((Date.now() - studySession.startTime) / 60000);
  const session = {
    duration,
    lessonsCompleted: studySession.lessonsCompleted,
    quizScore: studySession.quizScore,
    date: new Date().toISOString()
  };
  studySession.startTime = null;
  return session;
}

function accueil() {
  const stats = getStats();
  const currentStreak = updateStreak();
  app.innerHTML = `
    <h1>MES RÉVISIONS</h1>
    <p style="font-size: 1.3rem; color: var(--text-dark); font-weight: 600;">Chaque cours est un maillon. Choisis-en un pour commencer ton apprentissage.</p>
    <div class="stats-bar">
      <div class="stat-item">
        <span class="stat-value">${stats.compris}</span>
        <span class="stat-label">Comprises</span>
      </div>
      <div class="stat-item">
        <span class="stat-value">${stats.totalLecons}</span>
        <span class="stat-label">Total</span>
      </div>
      <div class="stat-item">
        <span class="stat-value">${stats.progression}%</span>
        <span class="stat-label">Progression</span>
      </div>
      <div class="stat-item" style="background:var(--accent-pink)">
        <span class="stat-value">🔥 ${currentStreak.current}</span>
        <span class="stat-label">Série</span>
      </div>
    </div>
    ${COURS.map(c => {
      const n = c.lecons.filter((l, i) => vu[c.id + i]).length;
      const isFavori = favoris.includes(c.id);
      return `
        <button class="course" data-go="${c.id}-lecons" aria-label="${c.titre}">
          <b>${c.titre}</b>
          ${c.module ? `<span class="tag">${c.module}</span>` : ''}
          ${isFavori ? '<span class="tag" style="background:var(--accent-pink)">⭐ FAVORI</span>' : ''}
          <br>
          <span style="color:var(--text-dark);font-weight:700;font-size:1rem">${n} / ${c.lecons.length} leçons comprises</span>
          <progress value="${n}" max="${c.lecons.length}" aria-label="Progression du cours"></progress>
        </button>
      `;
    }).join('')}
    ${COURS.length ? `<div class="course soon"><b>➕ PROCHAIN COURS</b><span style="color:var(--gray-dark);font-weight:600">Importe un fichier pour ajouter une fiche.</span></div>` : `<div class="q empty-courses"><h2>Ton espace est prêt</h2><p>Il n’y a pas encore de cours. Importe tes notes ou tes fichiers et l’IA créera tes fiches, exercices et quiz.</p><button class="on primary" data-go="import">Créer mon premier cours avec l’IA</button></div>`}
  `;
}

function toggleFavori(coursId) {
  const index = favoris.indexOf(coursId);
  if (index > -1) {
    favoris.splice(index, 1);
  } else {
    favoris.push(coursId);
  }
  try {
    localStorage.setItem('favoris', JSON.stringify(favoris));
  } catch (e) {}
}

function page(c, tab) {
  const tabs = [
    ['lecons', 'Leçons'],
    ['pas', 'Pas à pas'],
    ['sim', 'Simulateur'],
    ['cartes', 'Cartes'],
    ['quiz', 'Quiz'],
    ['td', 'Exercices'],
    ['defi', 'Défi groupe']
  ].filter(t => (!['sim', 'pas'].includes(t[0]) || c.sim) && (t[0] !== 'defi' || c.sharedCode));
  if (!tabs.some(t => t[0] === tab)) tab = 'lecons';

  const isFavori = favoris.includes(c.id);

  app.innerHTML = `
    <button data-go="">← Tous les cours</button>
    <div class="course-header">
      <h1>${c.titre}</h1>
      <div class="course-actions">
      <button data-course-share="${c.id}">Partager le cours</button>
      <button data-fav="${c.id}" class="${isFavori ? 'on' : ''}" aria-label="${isFavori ? 'Retirer des favoris' : 'Ajouter aux favoris'}">
        ${isFavori ? '⭐ Favori' : '☆ Ajouter favori'}
      </button>
      </div>
    </div>
    <p class="course-share-status" id="course-share-status" aria-live="polite"></p>
    <nav aria-label="Navigation du cours">
      ${tabs.map(t => `<button class="${t[0] == tab ? 'on' : ''}" data-go="${c.id}-${t[0]}">${t[1]}</button>`).join('')}
    </nav>
    <section aria-live="polite"></section>
  `;

  const s = $('section');

  if (tab == 'lecons') {
    s.innerHTML = c.lecons.map((l, i) => `
      <details ${i == 0 ? 'open' : ''}>
        <summary>
          <span class="lesson-title">${l[0]}${vu[c.id + i] ? ' ✓' : ''}</span>
          ${l[2] ? `<span class="tag">${l[2]}</span>` : ''}
        </summary>
        ${l[1]}
        <button class="${vu[c.id + i] ? 'on' : ''}" data-vu="${c.id + i}" aria-label="${vu[c.id + i] ? 'Marquer comme non compris' : 'Marquer comme compris'}">
          ${vu[c.id + i] ? '✓ COMPRIS' : '○ MARQUER COMPRIS'}
        </button>
      </details>
    `).join('');
  }

  if (tab == 'pas') {
    let n = Object.keys(PAS)[0];
    let i = 0;
    const voir = () => {
      const e = PAS[n];
      s.innerHTML = `
        <div class="pas-nav">
          ${Object.keys(PAS).map(k => `<button class="${k == n ? 'on' : ''}" data-n="${k}">${k}</button>`).join('')}
        </div>
        <div class="q">
          <p>Étape ${i + 1} sur ${e.length}</p>
          <p aria-live="polite"><b>${e[i][0]}</b></p>
          ${e[i][1]}
        </div>
        <div class="pas-controls">
          <button data-d="-1" ${i == 0 ? 'disabled' : ''}>← Précédent</button>
          <button data-d="1" ${i == e.length - 1 ? 'disabled' : ''}>Suivant →</button>
        </div>
      `;
    };
    voir();
    s.onclick = e => {
      const d = e.target.dataset;
      if (d.n) {
        n = d.n;
        i = 0;
      } else if (d.d) {
        i = Math.max(0, Math.min(PAS[n].length - 1, i + +d.d));
      } else {
        return;
      }
      voir();
    };
  }

  if (tab == 'cartes') {
    let paquet = c.quiz.map(q => [q[0], q[1][q[2]] + '. ' + q[3]]).sort(() => Math.random() - 0.5);
    let dos = 0;
    const voir = () => {
      s.innerHTML = paquet.length
        ? `
          <p><strong>${paquet.length}</strong> carte(s) à revoir. Clique sur la carte pour la retourner.</p>
          <button class="flash" data-a="t" aria-label="Retourner la carte">${paquet[0][dos]}</button>
          ${dos ? `
            <div class="carte-controls">
              <button data-a="ok" class="good">✓ Je savais</button>
              <button data-a="no" class="bad">✗ À revoir</button>
            </div>
          ` : ''}
        `
        : c.quiz.length
          ? `<p>🎉 Tu connais toutes les cartes !</p><button data-a="r">Recommencer</button>`
          : '<p>Ce cours n’a pas encore de question pour créer des cartes.</p>';
    };
    voir();
    s.onclick = e => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a == 'r') return page(c, 'cartes');
      if (a == 't') {
        dos ^= 1;
      } else {
        const x = paquet.shift();
        if (a == 'no') paquet.push(x);
        dos = 0;
      }
      voir();
    };
  }

  if (tab == 'td') {
    s.innerHTML = `
      <p class="tip">Essaie sur papier avant d'ouvrir la correction.</p>
      ${c.td.length ? c.td.map(e => `
        <div class="q">
          <b>${e[0]}</b>
          <details>
            <summary>Voir la correction</summary>
            ${e[1]}
          </details>
        </div>
      `).join('') : '<p class="q">Aucun exercice n’est encore disponible pour ce cours.</p>'}
    `;
  }

  if (tab == 'quiz') {
    s.innerHTML = c.quiz.length ? c.quiz.map((q, i) => `
      <div class="q" data-q="${i}">
        <p><b>${q[0]}</b></p>
        ${q[1].map((o, j) => `<button class="opt" data-rep="${j}">${o}</button>`).join('')}
        <p hidden></p>
      </div>
    `).join('') + '<p id="score" aria-live="polite"></p><button data-go2>↻ Recommencer</button>' : '<p class="q">Ce cours n’a pas encore de question de quiz.</p>';

    let ok = 0;
    let fait = 0;
    s.onclick = e => {
      if (e.target.hasAttribute('data-go2')) return page(c, 'quiz');
      const b = e.target.closest('[data-rep]');
      if (!b) return;
      const d = b.closest('.q');
      if (d.dataset.done) return;
      d.dataset.done = 1;
      const q = c.quiz[d.dataset.q];
      const bon = +b.dataset.rep == q[2];
      fait++;
      ok += bon;
      b.classList.add(bon ? 'good' : 'bad');
      d.querySelectorAll('[data-rep]')[q[2]].classList.add('good');
      const p = d.querySelector('p[hidden]');
      p.hidden = false;
      p.textContent = (bon ? '✓ Correct. ' : '✗ Faux. ') + q[3];
      $('#score').textContent = `Score : ${ok} sur ${fait} (${c.quiz.length} questions)`;
    };
  }

  if (tab == 'sim') {
    s.innerHTML = `
      <p>Modifie la liste et regarde les flèches et le code.</p>
      <div class="sim-controls">
        <input id="v" type="number" value="9" aria-label="Valeur à ajouter">
        <button data-op="tete">+ Tête</button>
        <button data-op="fin">+ Fin</button>
        <button data-op="sup">− Tête</button>
        <button data-op="par">▶ Parcourir</button>
        <button data-op="vide">🗑 Vider</button>
      </div>
      <div class="chain"></div>
      <pre aria-live="polite"></pre>
    `;
    dessin();
    s.onclick = e => {
      const op = e.target.dataset.op;
      if (!op) return;
      clearInterval(timer);
      const v = parseInt($('#v').value, 10) || 0;
      let m = '';

      if ((op == 'tete' || op == 'fin') && liste.length >= 10) {
        $('pre').textContent = 'Le simulateur s\'arrête à 10 cellules.';
        return;
      }

      if (op == 'tete') {
        liste.unshift(v);
        dessin(0);
        m = `c->val = ${v};\nc->suiv = tete;\ntete = c;   // coût constant`;
      }

      if (op == 'fin') {
        liste.push(v);
        dessin(liste.length - 1);
        m = `p avance jusqu'à la dernière cellule\np->suiv = c;   // c->suiv = NULL`;
      }

      if (op == 'sup') {
        if (!liste.length) {
          m = 'Liste vide : rien à supprimer.';
        } else {
          liste.shift();
          m = 's = tete->suiv;\nfree(tete);\ntete = s;';
        }
        dessin();
      }

      if (op == 'vide') {
        m = `${liste.length} free effectué(s).\ntete = NULL;`;
        liste = [];
        dessin();
      }

      if (op == 'par') {
        let i = 0;
        let txt = '';
        const pas = () => {
          if (i >= liste.length) {
            clearInterval(timer);
            dessin();
            $('pre').textContent = txt + 'NULL : fin de la boucle';
            return;
          }
          dessin(i);
          txt += liste[i] + ' → ';
          $('pre').textContent = txt;
          i++;
        };
        pas();
        timer = setInterval(pas, 800);
        return;
      }

      $('pre').textContent = m;
    };
  }
}

function dessin(h) {
  $('.chain').innerHTML = `
    <b>tete</b>
    <span class="arr">→</span>
    ${liste.map((v, i) => `
      <span class="cell ${i === h ? 'hl' : ''}">
        <span>${v}</span>
        <span>•</span>
      </span>
      <span class="arr">→</span>
    `).join('')}
    <b>NULL</b>
  `;
}

function route() {
  clearInterval(timer);
  clearInterval(examenTimer);
  const scrollToTop = () => {
    const scrollBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, 0);
    document.documentElement.style.scrollBehavior = scrollBehavior;
  };
  scrollToTop();
  requestAnimationFrame(() => requestAnimationFrame(scrollToTop));
  if (!window.account?.state?.user && location.hash !== '#compte') {
    location.hash = 'compte';
    return;
  }
  // ia.js replaces the built-in course view with the account-scoped views.
  // Wait for it before rendering so the reference course never flashes on screen.
  if (typeof VUES === 'undefined') return;
  const hash = location.hash.slice(1);
  const c = COURS.find(course => hash.startsWith(`${course.id}-`));
  if (c) {
    const tab = hash.slice(c.id.length + 1);
    page(c, tab || 'lecons');
    return;
  }
  accueil();
}

function navigateToRoute(destination) {
  const hash = destination ? `#${destination}` : '';
  const nextUrl = `${location.pathname}${location.search}${hash}`;
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  if (currentUrl !== nextUrl) history.pushState({ appRoute: true }, '', nextUrl);
  route();
}

document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]');
  if (g) {
    if (!window.account?.state?.user && g.dataset.go !== 'compte') {
      navigateToRoute('compte');
      return;
    }
    navigateToRoute(g.dataset.go);
    return;
  }

  const b = e.target.closest('[data-vu]');
  if (b) {
    const k = b.dataset.vu;
    const wasCompris = vu[k];
    vu[k] = !vu[k];
    try {
      localStorage.setItem('vu', JSON.stringify(vu));
    } catch (x) {}
    b.classList.toggle('on');
    b.textContent = vu[k] ? '✓ COMPRIS' : '○ MARQUER COMPRIS';
    const summary = b.closest('details').querySelector('summary');
    const label = summary.querySelector('.lesson-title');
    if (label) label.textContent = label.textContent.replace(/\s*✓\s*$/, '') + (vu[k] ? ' ✓' : '');

    // Track study session
    if (!wasCompris && vu[k]) {
      studySession.lessonsCompleted++;
    }
  }

  const fav = e.target.closest('[data-fav]');
  if (fav) {
    toggleFavori(fav.dataset.fav);
    const courseId = fav.dataset.fav;
    const c = COURS.find(x => x.id == courseId);
    if (c) page(c, location.hash.split('-')[1] || 'lecons');
  }
});

// Keyboard shortcuts
document.addEventListener('keydown', e => {
  // Escape to go home
  if (e.key === 'Escape' && location.hash !== '') {
    location.hash = '';
  }

  // Space to toggle lesson completion when on a lesson
  if (e.key === ' ' && e.target instanceof Element && e.target.closest('[data-vu]')) {
    e.preventDefault();
    e.target.closest('[data-vu]').click();
  }
});

let popstateHash = null;
addEventListener('popstate', () => {
  popstateHash = location.hash;
  route();
});
addEventListener('hashchange', () => {
  if (popstateHash === location.hash) {
    popstateHash = null;
    return;
  }
  route();
});
