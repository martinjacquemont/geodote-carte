'use strict';
/*
  ====================================================
  GÉODOTE — carte des mémoires de l'IFG (site public)
  ====================================================
  Ce site est en LECTURE SEULE :
   - il ne contient aucun formulaire, aucun moyen d'ajouter, de modifier
     ou de supprimer un mémoire ;
   - il ne stocke rien dans le navigateur ;
   - il ne contacte aucun serveur autre que le sien (et les images du fond de carte).
  Toutes les données viennent du fichier memoires.json, mis à jour
  uniquement par l'administrateur.

  Chaque mémoire peut renvoyer vers sa FICHE sur le site Omeka de l'IFG (pas vers
  le PDF). Le fichier de données ne contient que le NUMÉRO de la fiche : l'adresse
  est construite ici, avec un numéro entier vérifié, donc impossible à détourner.

  Sécurité : le texte des mémoires est toujours inséré avec textContent
  (jamais avec innerHTML), donc un titre contenant du code HTML s'affiche
  tel quel et ne peut rien exécuter.
*/

const LIBELLES = { M1: 'Master 1', M2: 'Master 2' };
const COULEURS = { M1: '#7a1f2e', M2: '#2b6a78' };
const URL_FICHE = 'https://omeka.geopolitique.net/items/show/';
const URL_FOND = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}';

let carte = null;
let groupeClusters = null;
let tousLesMemoires = [];
let filtreRegion = null;

/* État du tableau */
let triColonne = 'annee';
let triOrdre = 'desc';
let filtreNiveau = 'tous';

const collateur = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });


/* ====================================================
   OUTILS
   ==================================================== */
/* Crée un élément avec son texte (sans jamais interpréter de HTML) */
function el(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte !== undefined && texte !== null) e.textContent = texte;
  return e;
}

/* minuscules sans accents : "Égypte" -> "egypte" */
function normaliser(texte) {
  return String(texte || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/* Vérifie et nettoie les données reçues : on ne garde que ce qui est attendu */
function nettoyerDonnees(brut) {
  const liste = brut && Array.isArray(brut.memoires) ? brut.memoires : [];
  return liste.map(function(m) {
    return {
      id: Number(m.id),
      titre: String(m.titre || '').trim(),
      auteur: String(m.auteur || '').trim(),
      annee: Number(m.annee) || 0,
      ville: String(m.ville || '').trim(),
      pays: String(m.pays || '').trim(),
      region: String(m.region || '').trim(),
      lat: Number(m.lat),
      lng: Number(m.lng),
      statut: m.statut,
      omeka: Number.isInteger(m.omeka_id) && m.omeka_id > 0 ? m.omeka_id : null
    };
  }).filter(function(m) {
    return m.titre && Number.isFinite(m.lat) && Number.isFinite(m.lng) &&
           Math.abs(m.lat) <= 90 && Math.abs(m.lng) <= 180 &&
           (m.statut === 'M1' || m.statut === 'M2');
  });
}

function memoiresFiltres() {
  return filtreRegion
    ? tousLesMemoires.filter(function(m) { return m.region === filtreRegion; })
    : tousLesMemoires;
}


/* ====================================================
   CARTE — UN SEUL MONDE, SANS RÉPÉTITION
   ====================================================
   maxBounds + maxBoundsViscosity = 1 : impossible de faire défiler la carte
   au-delà du monde (plus de cartes répétées à gauche et à droite).
   noWrap : les images du fond ne se répètent pas.
   Le zoom minimum est calculé pour que le monde remplisse toute la largeur.
*/
function ajusterZoomMinimum() {
  const taille = carte.getSize();
  if (!taille.x || !taille.y) return;            // carte masquée : on réessaiera à l'affichage
  const zoom = carte.getBoundsZoom(L.latLngBounds([[-58, -180], [84, 180]]), true);
  if (!Number.isFinite(zoom)) return;
  carte.setMinZoom(zoom);
  if (carte.getZoom() < zoom) carte.setZoom(zoom);
}

function initialiserCarte() {
  const limitesMonde = L.latLngBounds([[-85, -180], [85, 180]]);

  carte = L.map('map', {
    center: [28, 12],
    zoom: 2,
    minZoom: 2,
    maxZoom: 12,
    zoomSnap: 0.5,
    zoomDelta: 0.5,
    maxBounds: limitesMonde,
    maxBoundsViscosity: 1.0,
    worldCopyJump: false
  });

  L.tileLayer(URL_FOND, {
    attribution: 'Tiles &copy; Esri',
    maxZoom: 16,
    noWrap: true,
    bounds: limitesMonde
  }).addTo(carte);

  groupeClusters = L.markerClusterGroup({
    showCoverageOnHover: false,
    spiderfyOnMaxZoom: true,
    maxClusterRadius: 50
  });
  carte.addLayer(groupeClusters);

  ajusterZoomMinimum();
  carte.on('resize', ajusterZoomMinimum);
}


/* ====================================================
   PASTILLES (M1 bordeaux / M2 bleu-vert)
   ==================================================== */
function creerIcone(statut) {
  const couleur = COULEURS[statut];
  // Le SVG ne contient que des valeurs fixes définies ici (rien qui vienne des données)
  return L.divIcon({
    html:
      '<svg width="34" height="48" viewBox="0 0 36 50" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M18 0 C8.1 0 0 8.1 0 18 C0 31.5 18 50 18 50 C18 50 36 31.5 36 18 C36 8.1 27.9 0 18 0Z" fill="' + couleur + '"/>' +
      '<circle cx="18" cy="18" r="11" fill="white" opacity="0.96"/>' +
      '<text x="18" y="22" text-anchor="middle" font-family="Inter, sans-serif" font-size="9" font-weight="800" fill="' + couleur + '">' + statut + '</text>' +
      '</svg>',
    className: '',
    iconSize: [34, 48],
    iconAnchor: [17, 48],
    popupAnchor: [0, -46]
  });
}

/* Lien vers la fiche Omeka du mémoire (null si le numéro n'est pas connu) */
function creerLienFiche(m, classe, texte) {
  if (!m.omeka) return null;
  const a = el('a', classe, texte);
  a.href = URL_FICHE + m.omeka;        // m.omeka est un entier vérifié
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

/* Fiche d'un mémoire : titre, auteur, niveau, lieu, année, lien vers la fiche Omeka */
function creerFiche(m) {
  const racine = el('div', 'popup-contenu');

  const bandeau = el('div', 'popup-bandeau ' + m.statut.toLowerCase());
  bandeau.append(el('span', 'popup-badge', m.statut), el('span', 'popup-niveau', LIBELLES[m.statut]));

  const corps = el('div', 'popup-corps');
  corps.append(el('div', 'popup-titre', m.titre));
  if (m.auteur) corps.append(el('div', 'popup-auteur', m.auteur));

  const lieu = [m.ville, m.pays].filter(Boolean).join(', ');
  if (lieu) corps.append(el('div', 'popup-tag', '📍 ' + lieu));
  if (m.annee) corps.append(el('div', 'popup-tag', '🗓 ' + m.annee));

  const lien = creerLienFiche(m, 'popup-lien ' + m.statut.toLowerCase(), 'Voir la fiche du mémoire →');
  if (lien) corps.append(lien);

  racine.append(bandeau, corps);
  return racine;
}


/* ====================================================
   AFFICHAGE AU SURVOL
   ====================================================
   La fiche s'ouvre dès que la souris touche la pastille. Elle se ferme
   350 ms après que la souris ait quitté la pastille et la fiche.
*/
let minuteurFermeture = null;
function annulerFermeture() { clearTimeout(minuteurFermeture); }
function planifierFermeture() {
  clearTimeout(minuteurFermeture);
  minuteurFermeture = setTimeout(function() { carte.closePopup(); }, 350);
}

function afficherPins(memoires) {
  groupeClusters.clearLayers();
  document.getElementById('compteur-nombre').textContent = memoires.length;

  const pins = memoires.map(function(m) {
    const pin = L.marker([m.lat, m.lng], { icon: creerIcone(m.statut) });
    pin.bindPopup(creerFiche(m), { maxWidth: 300, autoPanPadding: [30, 30] });

    // Nom accessible pour les lecteurs d'écran (sans info-bulle qui doublonnerait la fiche)
    pin.on('add', function() { const e = this.getElement(); if (e) e.setAttribute('aria-label', m.titre); });

    pin.on('mouseover', function() { annulerFermeture(); this.openPopup(); });
    pin.on('mouseout', planifierFermeture);
    pin.on('click', function() { annulerFermeture(); this.openPopup(); });

    pin.on('popupopen', function(e) {
      const element = e.popup.getElement();
      if (element && !element._survolActif) {
        element._survolActif = true;
        element.addEventListener('mouseenter', annulerFermeture);
        element.addEventListener('mouseleave', planifierFermeture);
      }
    });
    return pin;
  });
  groupeClusters.addLayers(pins);
}


/* ====================================================
   FILTRES PAR RÉGION
   ==================================================== */
function creerFiltres() {
  const conteneur = document.getElementById('filtres-boutons');
  conteneur.replaceChildren();               // toujours repartir d'un menu vide
  const regions = Array.from(new Set(tousLesMemoires.map(function(m) { return m.region; })))
    .filter(Boolean).sort(collateur.compare);

  function ajouter(libelle, region) {
    const bouton = el('button', 'filtre-btn', libelle);
    bouton.type = 'button';
    const actif = filtreRegion === region;
    if (actif) bouton.classList.add('actif');
    bouton.setAttribute('aria-pressed', String(actif));
    bouton.addEventListener('click', function() {
      filtreRegion = region;
      conteneur.querySelectorAll('.filtre-btn').forEach(function(b) {
        const estCelui = b === bouton;
        b.classList.toggle('actif', estCelui);
        b.setAttribute('aria-pressed', String(estCelui));
      });
      rafraichir();
    });
    conteneur.append(bouton);
  }

  ajouter('Tous', null);
  regions.forEach(function(r) { ajouter(r, r); });
}


/* ====================================================
   TABLEAU
   ==================================================== */
function afficherTableau() {
  const tbody = document.getElementById('tableau-body');
  let lignes = memoiresFiltres();

  if (filtreNiveau !== 'tous') {
    lignes = lignes.filter(function(m) { return m.statut === filtreNiveau; });
  }

  const recherche = normaliser(document.getElementById('tableau-recherche').value.trim());
  if (recherche) {
    lignes = lignes.filter(function(m) {
      return normaliser(m.titre + ' ' + m.auteur + ' ' + m.ville + ' ' + m.pays + ' ' + m.region).includes(recherche);
    });
  }

  lignes = lignes.slice().sort(function(a, b) {
    const va = a[triColonne], vb = b[triColonne];
    const r = (typeof va === 'number') ? va - vb : collateur.compare(String(va), String(vb));
    return triOrdre === 'asc' ? r : -r;
  });

  document.getElementById('tableau-compteur').textContent =
    lignes.length + ' mémoire' + (lignes.length > 1 ? 's' : '');

  document.querySelectorAll('.th-btn').forEach(function(bouton) {
    const fleche = bouton.querySelector('.tri-fleche');
    const actif = bouton.dataset.col === triColonne;
    bouton.classList.toggle('actif', actif);
    fleche.textContent = actif ? (triOrdre === 'asc' ? ' ▲' : ' ▼') : ' ↕';
    bouton.closest('th').setAttribute('aria-sort', actif ? (triOrdre === 'asc' ? 'ascending' : 'descending') : 'none');
  });

  tbody.replaceChildren();
  if (lignes.length === 0) {
    const tr = el('tr');
    const td = el('td', 'td-vide', 'Aucun mémoire ne correspond à votre recherche.');
    td.colSpan = 7;
    tr.append(td);
    tbody.append(tr);
    return;
  }

  const fragment = document.createDocumentFragment();
  lignes.forEach(function(m) {
    const tr = el('tr');

    const tdNiveau = el('td');
    tdNiveau.append(el('span', 'badge ' + m.statut.toLowerCase(), m.statut));

    const tdTitre = el('td', 'td-titre', m.titre);
    tdTitre.title = m.titre;

    const tdFiche = el('td', 'td-fiche');
    const lien = creerLienFiche(m, 'lien-fiche', 'Voir →');
    if (lien) {
      lien.setAttribute('aria-label', 'Voir la fiche du mémoire : ' + m.titre);
      tdFiche.append(lien);
    } else {
      tdFiche.append(el('span', 'td-sans-fiche', '—'));
    }

    tr.append(
      tdNiveau,
      tdTitre,
      el('td', 'td-auteur', m.auteur || '—'),
      el('td', 'td-annee', m.annee || '—'),
      el('td', 'td-ville', m.ville || '—'),
      el('td', 'td-pays', m.pays || '—'),
      tdFiche
    );
    fragment.append(tr);
  });
  tbody.append(fragment);
}

function tableauVisible() {
  return document.getElementById('vue-tableau').classList.contains('active');
}


/* ====================================================
   NAVIGATION ET MISE À JOUR
   ==================================================== */
function rafraichir() {
  afficherPins(memoiresFiltres());
  if (tableauVisible()) afficherTableau();
}

function afficherVue(nom) {
  document.querySelectorAll('.vue').forEach(function(v) { v.classList.remove('active'); });
  document.getElementById('vue-' + nom).classList.add('active');

  document.querySelectorAll('.nav-btn').forEach(function(b) {
    const actif = b.dataset.vue === nom;
    b.classList.toggle('active', actif);
    if (actif) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });

  if (nom === 'carte' && carte) {
    setTimeout(function() { carte.invalidateSize(); ajusterZoomMinimum(); }, 50);
  }
  if (nom === 'tableau') afficherTableau();
}

function brancherEvenements() {
  document.querySelectorAll('.nav-btn').forEach(function(b) {
    b.addEventListener('click', function() { afficherVue(b.dataset.vue); });
  });

  document.querySelectorAll('.th-btn').forEach(function(b) {
    b.addEventListener('click', function() {
      const col = b.dataset.col;
      if (triColonne === col) {
        triOrdre = triOrdre === 'asc' ? 'desc' : 'asc';
      } else {
        triColonne = col;
        triOrdre = col === 'annee' ? 'desc' : 'asc';
      }
      afficherTableau();
    });
  });

  document.querySelectorAll('.filtre-niveau-btn').forEach(function(b) {
    b.addEventListener('click', function() {
      filtreNiveau = b.dataset.niveau;
      document.querySelectorAll('.filtre-niveau-btn').forEach(function(x) {
        x.classList.toggle('actif', x === b);
      });
      afficherTableau();
    });
  });

  document.getElementById('tableau-recherche').addEventListener('input', afficherTableau);

  // Logo facultatif : affiché seulement si le fichier logo-geodote.png existe
  const logo = document.getElementById('logo');
  if (logo) {
    const montrer = function() { if (logo.naturalWidth > 0) logo.hidden = false; };
    logo.addEventListener('load', montrer);
    if (logo.complete) montrer();
  }
}


/* ====================================================
   CHARGEMENT DES DONNÉES
   ==================================================== */
function afficherErreurDonnees() {
  const zone = document.getElementById('map');
  zone.replaceChildren();
  const bloc = el('div', 'erreur-donnees');
  bloc.append(
    el('h2', null, 'Impossible de charger les données'),
    el('p', null, 'Ouvrez le site depuis un serveur web (par exemple l\'extension « Live Server » de VS Code), pas en double-cliquant sur le fichier.')
  );
  zone.append(bloc);
}

function chargerDonnees() {
  return fetch('memoires.json', { cache: 'no-cache' })
    .then(function(r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function(brut) {
      tousLesMemoires = nettoyerDonnees(brut);
      creerFiltres();
      rafraichir();
    })
    .catch(function(erreur) {
      console.error('Chargement des données impossible :', erreur);
      afficherErreurDonnees();
    });
}

document.addEventListener('DOMContentLoaded', function() {
  initialiserCarte();
  brancherEvenements();
  chargerDonnees();
});
