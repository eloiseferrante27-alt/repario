# Répario

SaaS de suivi des pannes pour les petites entreprises : un employé signale, un technicien traite, le responsable suit.

En ligne : https://repario-eloise.azurewebsites.net (boutons de démonstration, sans mot de passe)

## Architecture

| Dossier | Rôle | Hébergement | Données |
| --- | --- | --- | --- |
| `passerelle` | Interface web et point d'entrée des API | App Service (PaaS) | aucune |
| `service-utilisateurs` | Entreprises, comptes, connexion, rôles | App Service (PaaS) | MySQL, base `utilisateurs` |
| `service-interventions` | Pannes, suivi, tableau de bord | App Service (PaaS) | MySQL, base `interventions` |
| `service-rapports` | Rapport automatique à la clôture | Azure Functions (FaaS) | Table Storage `rapports` |

MySQL tourne sur une VM Ubuntu (IaaS), joignable seulement depuis le réseau privé des applications.
À la clôture, `service-interventions` dépose un message dans la file `interventions-cloturees`, qui déclenche la fonction.

## API (par la passerelle)

| Appel | Accès |
| --- | --- |
| `POST /api/utilisateurs/inscription`, `/connexion`, `/demo` | public |
| `GET /api/utilisateurs/comptes` | connecté |
| `POST /api/utilisateurs/comptes` | responsable |
| `GET` et `POST /api/interventions/interventions` | connecté |
| `POST /api/interventions/avancer` | technicien, responsable |
| `GET /api/interventions/tableau-de-bord` | connecté |
| `GET /api/rapports/rapports` | connecté |

## Configuration

Tout passe par des variables d'environnement, aucun secret n'est dans le dépôt.

- Tous : `CLE_INTERNE` (appels entre services)
- Passerelle : `URL_UTILISATEURS`, `URL_INTERVENTIONS`, `URL_RAPPORTS`
- Utilisateurs et interventions : `BDD_HOTE`, `BDD_UTILISATEUR`, `BDD_MOT_DE_PASSE`, `SECRET_JETON`
- Utilisateurs : `MODE_DEMO` (1 pour activer les comptes de démonstration)
- Interventions : `STOCKAGE` ; rapports : `AzureWebJobsStorage`, `SECRET_JETON`

## Déployer et tester

- Ressources Azure : `infra/azure.sh`
- Code : chaque push sur `main` déploie les quatre services, puis lance le scénario complet
- À la main : `node tests/scenario.js https://repario-eloise.azurewebsites.net`

Projet réalisé par Éloïse Ferrante.
