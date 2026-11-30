---
id: platform-moyens-paiement
title: Moyens de paiement
keywords: moyens de paiement, moyen de paiement, passerelle, bisopay, cinetpay, notchpay, stripe, webhook, url de retour, sandbox, production, frais, cles de passerelle
paths: /platform/moyens-paiement
---

# Moyens de paiement

## À quoi ça sert
Moyens proposés aux cabinets pour régler leur abonnement et acheter des packs de crédits IA. Les clés des passerelles sont chiffrées (AES-256-GCM) et ne sont jamais réaffichées.

## Configurer un moyen
Champs : **Code**, **Libellé affiché**, **Mode** (**Sandbox (tests)** ou **Production (encaissements réels)**), **Frais (%)**, **Frais fixes**, **Montant minimum**, **Ordre d'affichage**, et les paramètres spécifiques de chaque passerelle (**BisoPay** conserve séparément les clés Test `sk_test_` et Live `sk_live_` pour basculer entre Test et Production en un clic).

La page affiche l'**URL de webhook** et l'**URL de retour** à recopier chez le fournisseur.

## Erreurs fréquentes
- Mode Sandbox laissé en production : aucun encaissement réel.
- URL de webhook non renseignée chez le fournisseur : les paiements restent en attente jusqu'à la relecture automatique.
