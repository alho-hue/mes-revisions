// Pour ajouter un cours : ajouter un objet dans ce tableau.
const COURS_REFERENCE_DATA=[{
id:'c5',module:'Algorithmique avancée et complexité',titre:'Cours 5 : listes simplement chaînées',sim:true,
lecons:[
['C’est quoi une liste chaînée ?','<p>Comme une chasse au trésor : chaque papier contient une information et dit où trouver le suivant. Chaque <b>cellule</b> contient une valeur <code>val</code> et l’adresse de la suivante <code>suiv</code>.</p><p>La liste est connue par l’adresse de sa première cellule : la <b>tête</b>. La dernière a <code>suiv = NULL</code>. Liste vide : <code>tete = NULL</code>.</p><pre>typedef struct Cellule {\n    int val;\n    struct Cellule *suiv;\n} Cellule;</pre>'],
['Parcourir','<p>Un pointeur <code>p</code> part de la tête et avance. On ne déplace jamais <code>tete</code>, sinon le début est perdu.</p><pre>for (Cellule *p = tete; p != NULL; p = p->suiv)\n    printf("%d -> ", p->val);</pre><p>Afficher, compter, chercher, additionner : même boucle, seul le contenu change.</p>'],
['Insérer en tête','<p>Créer, accrocher, puis déplacer la tête. <b>L’ordre compte.</b> Coût constant.</p><pre>Cellule *ajouter_tete(Cellule *tete, int v) {\n    Cellule *c = malloc(sizeof(Cellule));\n    if (c == NULL) return tete;\n    c->val = v;\n    c->suiv = tete;\n    return c;\n}</pre><p>Appel : <code>L = ajouter_tete(L, 9);</code></p>'],
['Insérer en fin','<p>Aller jusqu’à la <b>dernière</b> cellule. Cas spécial : la liste vide. Le coût grandit avec la longueur.</p><pre>Cellule *ajouter_fin(Cellule *tete, int v) {\n    Cellule *c = malloc(sizeof(Cellule));\n    if (c == NULL) return tete;\n    c->val = v; c->suiv = NULL;\n    if (tete == NULL) return c;\n    Cellule *p = tete;\n    while (p->suiv != NULL) p = p->suiv;\n    p->suiv = c;\n    return tete;\n}</pre>'],
['Supprimer et libérer','<p>Toujours noter la suivante <b>avant</b> <code>free</code>. <code>free(L)</code> seul ne libère qu’une cellule.</p><pre>Cellule *supprimer_tete(Cellule *tete) {\n    if (tete == NULL) return NULL;\n    Cellule *s = tete->suiv;\n    free(tete);\n    return s;\n}\n\nvoid liberer(Cellule *tete) {\n    while (tete != NULL)\n        tete = supprimer_tete(tete);\n}</pre>'],
['Tableau ou liste ?','<p><b>Tableau</b> : accès direct à <code>T[i]</code>, mais insérer au début oblige à tout décaler.</p><p><b>Liste</b> : insertion en tête immédiate et taille libre, mais il faut parcourir pour atteindre un élément, et chaque valeur coûte un pointeur en plus.</p>']],
quiz:[
['Comment note-t-on une liste vide ?',['tete = NULL','tete->val = 0','tete->suiv = tete'],0,'Aucune cellule, donc la tête ne pointe vers rien.'],
['Que fait free(L) sur une liste de 10 cellules ?',['Libère les 10','Libère la première seulement','Ne fait rien'],1,'Les 9 autres sont perdues : fuite mémoire.'],
['Ordre correct pour insérer en tête ?',['tete = c puis c->suiv = tete','c->suiv = tete puis tete = c'],1,'Sinon on perd l’ancienne liste.'],
['Liste 8 → 1 → 6 : que vaut L->suiv->suiv->val ?',['8','1','6'],2,'On suit deux flèches.'],
['Quelle insertion demande de parcourir toute la liste ?',['En tête','En fin'],1,'Il faut atteindre la dernière cellule.'],
['Une liste 5 → 3 → 7 : while (p->suiv != NULL) n++ donne',['2','3','4'],0,'La dernière cellule n’est pas comptée.']],
td:[
['Partir de L = NULL : tête 6, tête 2, fin 9, supprimer tête, fin 4, tête 4. Quelle liste ?','4 → 6 → 9 → 4 → NULL, avec 5 malloc et 1 free.'],
['Écrire nb_pairs(tete).','<pre>int nb_pairs(Cellule *tete) {\n    int n = 0;\n    for (Cellule *p = tete; p; p = p->suiv)\n        if (p->val % 2 == 0) n++;\n    return n;\n}</pre>'],
['Que ne va pas : for (p = tete; p; p = p->suiv) free(p); ?','On lit p->suiv après free(p). Il faut garder la suivante avant de libérer.'],
['Copier une liste.','<pre>Cellule *copier(Cellule *tete) {\n    Cellule *r = NULL;\n    for (Cellule *p = tete; p; p = p->suiv)\n        r = ajouter_fin(r, p->val);\n    return r;\n}</pre>'],
['Construire une liste depuis un tableau avec ajouter_tete.','Parcourir le tableau de i = n-1 jusqu’à 0.']]
}];
const c5=COURS_REFERENCE_DATA[0];
const D=(t,h)=>'<div class="chain"><b>tete</b><span class="arr">→</span>'+(t?t.split(',').map((v,i)=>`<span class="cell ${i===h?'hl':''}"><span>${v}</span><span>•</span></span><span class="arr">→</span>`).join(''):'')+'<b>NULL</b></div>';
const tip=t=>`<p class="tip">${t}</p>`, mini=(q,r)=>`<details><summary>Vérifie : ${q}</summary><p>${r}</p></details>`;
[D('5,3,7')+'<p>Ici la tête montre 5, 5 montre 3, 3 montre 7, et 7 ne montre rien. Les cellules peuvent être n’importe où en mémoire : seuls les pointeurs les relient.</p>'+tip('<code>p->val</code> veut dire « la case val de la cellule pointée par p ». C’est pareil que <code>(*p).val</code>.')+mini('que vaut tete->suiv->val ?','3 : on suit une flèche depuis la tête.'),
D('5,3,7',1)+'<p>Déroulement : p est sur 5, puis sur 3 (en jaune), puis sur 7, puis vaut NULL et la boucle s’arrête.</p>'+tip('<code>p != NULL</code> visite toutes les cellules. <code>p->suiv != NULL</code> s’arrête sur la dernière.')+mini('combien de tours pour une liste vide ?','Zéro : p vaut NULL dès le départ.'),
'<p>Avant puis après <code>ajouter_tete(L, 9)</code> :</p>'+D('5,3')+D('9,5,3',0)+tip('La fonction reçoit une copie de la tête. Sans <code>L =</code>, ta liste ne change pas et la cellule est perdue.')+mini('après tête 1, tête 2, tête 3, quel ordre ?','3 → 2 → 1 : l’ordre est inversé.'),
D('5,3,9',2)+tip('Sans le test de liste vide, <code>p->suiv</code> avec p = NULL fait planter le programme.')+mini('quelle condition pour atteindre la dernière cellule ?','while (p->suiv != NULL)'),
'<p>Après suppression de la tête de 5 → 3 → 7 :</p>'+D('3,7',0)+tip('Un malloc = un free. Après <code>liberer(L)</code>, écris <code>L = NULL</code>, sinon L pointe vers une mémoire rendue.')+mini('pourquoi pas free puis tete->suiv ?','La cellule est déjà libérée : on lit une mémoire qui ne nous appartient plus.'),
tip('À l’examen : choisis la liste si on ajoute ou retire souvent au début, le tableau si on lit souvent l’élément numéro i.')+mini('qui prend le plus de mémoire ?','La liste : un pointeur en plus par valeur.')
].forEach((x,i)=>c5.lecons[i][1]+=x);
c5.lecons.push(['Somme, maximum, recherche','<p>Trois fonctions à connaître par cœur.</p><pre>int somme(Cellule *tete) {\n    int s = 0;\n    for (Cellule *p = tete; p; p = p->suiv) s += p->val;\n    return s;\n}\n\nint maximum(Cellule *tete) {      /* liste non vide */\n    int m = tete->val;\n    for (Cellule *p = tete->suiv; p; p = p->suiv)\n        if (p->val > m) m = p->val;\n    return m;\n}\n\nint contient(Cellule *tete, int v) {\n    for (Cellule *p = tete; p; p = p->suiv)\n        if (p->val == v) return 1;\n    return 0;\n}</pre>'+tip('maximum commence avec la première valeur, pas avec 0 : sinon une liste de nombres négatifs donne un faux résultat.')]);
c5.quiz.push(['sizeof(Cellule) dans le cours vaut',['8 octets','12 octets','16 octets'],2,'4 pour val, 4 d’alignement, 8 pour le pointeur.'],
['ajouter_tete 4, fin 8, tête 1, fin 6 donne',['1 → 4 → 8 → 6','4 → 8 → 1 → 6','6 → 1 → 8 → 4'],0,'La tête ajoute devant, la fin derrière.'],
['Pourquoi écrire L = supprimer_tete(L) ?',['Pour libérer deux fois','Parce que la tête change'],1,'La fonction renvoie la nouvelle tête.'],
['tete[2] sur une liste chaînée',['Donne la 3e valeur','N’est pas correct'],1,'Les cellules ne sont pas contiguës.']);
c5.td.push(['Que fait ce code sur 5 → 3 → 7 ?<pre>while (tete->suiv != NULL) {\n    printf("%d ", tete->val);\n    tete = tete->suiv;\n}\nfree(tete);</pre>','Il affiche « 5 3 », libère seulement 7 et perd 5 et 3. Sur une liste vide, il plante.'],
['Compter les occurrences de v.','<pre>int nb_occurrences(Cellule *tete, int v) {\n    int n = 0;\n    for (Cellule *p = tete; p; p = p->suiv)\n        if (p->val == v) n++;\n    return n;\n}</pre>']);
const PAS={
'Insérer en tête':[['Liste de départ.',D('5,3')],['On crée c avec la valeur 9. Elle n’est reliée à rien.','<div class="chain"><b>c</b><span class="arr">→</span><span class="cell hl"><span>9</span><span>?</span></span></div>'+D('5,3')],['c->suiv = tete : c montre maintenant 5. La tête n’a pas encore bougé.','<div class="chain"><b>c</b><span class="arr">→</span><span class="cell hl"><span>9</span><span>•</span></span><span class="arr">↘</span></div>'+D('5,3')],['tete = c : 9 est la première cellule.',D('9,5,3',0)]],
'Insérer en fin':[['On veut ajouter 9. p part de la tête.',D('5,3,7',0)],['p->suiv n’est pas NULL : on avance.',D('5,3,7',1)],['p est sur la dernière cellule : p->suiv vaut NULL, on s’arrête.',D('5,3,7',2)],['p->suiv = c : 9 est accroché à la fin.',D('5,3,7,9',3)]],
'Supprimer la tête':[['On veut supprimer 5.',D('5,3,7',0)],['suivante = tete->suiv : on note l’adresse de 3.',D('5,3,7',1)],['free(tete) puis on renvoie suivante.',D('3,7',0)]],
'Libérer tout':[['Au départ, trois cellules.',D('5,3,7',0)],['5 est libérée, la tête passe à 3.',D('3,7',0)],['3 est libérée.',D('7',0)],['7 est libérée : tete = NULL. Trois malloc, trois free.',D('')]]};
// Le cours sert de modèle de rédaction à l’IA, mais chaque compte démarre sans cours.
const COURS_REFERENCE=COURS_REFERENCE_DATA[0];
const COURS=[];
