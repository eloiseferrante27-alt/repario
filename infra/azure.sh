#!/bin/bash
# Crée toutes les ressources Azure de Répario. À lancer dans Cloud Shell (Bash) : bash infra/azure.sh
# Prérequis : la VM vm-eloise-linux et son réseau vnet-eloise (TP précédent). Les secrets sont tirés au hasard, jamais affichés.
set -euo pipefail
RG=rg-repario; REGION=swedencentral; N=repario-eloise; STOCK=streparioeloise
RGVM=rg-eloise-linux; VM=vm-eloise-linux; VNET=vnet-eloise; NSG=nsg-eloise
DEPOT=${1:?Sujet OIDC du dépôt GitHub}
cd "$(dirname "$0")"
alea() { openssl rand -hex 24; }
MDP_U=$(alea); MDP_I=$(alea); JETON=$(alea); CLE=$(alea)

echo "1. Groupe et réseau"
for P in Microsoft.Insights Microsoft.OperationalInsights Microsoft.App; do az provider register -n $P --wait; done
az group create -n $RG -l $REGION -o none
az network vnet subnet create -g $RGVM --vnet-name $VNET -n snet-apps --address-prefixes 10.0.2.0/24 --delegations Microsoft.Web/serverFarms -o none
SOUS_RESEAU=$(az network vnet subnet show -g $RGVM --vnet-name $VNET -n snet-apps --query id -o tsv)
az network nsg rule create -g $RGVM --nsg-name $NSG -n MySQL-Applications --priority 200 --source-address-prefixes 10.0.2.0/24 --destination-port-ranges 3306 --protocol Tcp --access Allow -o none
az network nsg rule create -g $RGVM --nsg-name $NSG -n MySQL-Refuse --priority 210 --source-address-prefixes '*' --destination-port-ranges 3306 --protocol Tcp --access Deny -o none
az network nsg rule update -g $RGVM --nsg-name $NSG -n Allow-SSH --access Deny -o none

echo "2. MySQL sur la VM"
az vm run-command invoke -g $RGVM -n $VM --command-id RunShellScript --scripts @vm-mysql.sh --parameters "$MDP_U" "$MDP_I" --query "value[0].message" -o tsv | tail -8

echo "3. Stockage et Azure Function"
az storage account create -n $STOCK -g $RG -l $REGION --sku Standard_LRS --min-tls-version TLS1_2 --allow-blob-public-access false -o none
CNX=$(az storage account show-connection-string -n $STOCK -g $RG --query connectionString -o tsv)
az storage queue create -n interventions-cloturees --connection-string "$CNX" -o none
az functionapp create -n $N-rapports -g $RG --storage-account $STOCK --flexconsumption-location $REGION --runtime node --runtime-version 22 -o none
az functionapp config appsettings set -n $N-rapports -g $RG --settings SECRET_JETON=$JETON CLE_INTERNE=$CLE -o none
INSIGHTS=$(az functionapp config appsettings list -n $N-rapports -g $RG --query "[?name=='APPLICATIONINSIGHTS_CONNECTION_STRING'].value" -o tsv)

echo "4. App Service"
az appservice plan create -n plan-repario -g $RG -l $REGION --is-linux --sku B1 -o none
for A in $N $N-utilisateurs $N-interventions; do
  az webapp create -n $A -g $RG -p plan-repario --runtime "NODE:24-lts" --https-only true -o none
  az webapp config set -n $A -g $RG --always-on true --min-tls-version 1.2 --ftps-state Disabled --generic-configurations '{"healthCheckPath":"/sante"}' -o none
  az webapp log config -n $A -g $RG --docker-container-logging filesystem -o none
  az webapp config appsettings set -n $A -g $RG --settings CLE_INTERNE=$CLE APPLICATIONINSIGHTS_CONNECTION_STRING="$INSIGHTS" ApplicationInsightsAgent_EXTENSION_VERSION=~3 -o none
done
for A in $N-utilisateurs $N-interventions; do az webapp vnet-integration add -n $A -g $RG --vnet "${SOUS_RESEAU%/subnets/*}" --subnet snet-apps -o none; done
az webapp config appsettings set -n $N -g $RG -o none --settings URL_UTILISATEURS=https://$N-utilisateurs.azurewebsites.net \
  URL_INTERVENTIONS=https://$N-interventions.azurewebsites.net URL_RAPPORTS=https://$N-rapports.azurewebsites.net/api
az webapp config appsettings set -n $N-utilisateurs -g $RG -o none --settings BDD_HOTE=10.0.1.4 BDD_UTILISATEUR=svc_utilisateurs BDD_MOT_DE_PASSE=$MDP_U SECRET_JETON=$JETON MODE_DEMO=1
az webapp config appsettings set -n $N-interventions -g $RG -o none --settings BDD_HOTE=10.0.1.4 BDD_UTILISATEUR=svc_interventions BDD_MOT_DE_PASSE=$MDP_I SECRET_JETON=$JETON STOCKAGE="$CNX"

echo "5. Alerte et identité de déploiement GitHub"
az monitor metrics alert create -n alerte-erreurs -g $RG --scopes "$(az webapp show -n $N -g $RG --query id -o tsv)" --condition "total Http5xx > 5 with skipmetricvalidation" --window-size 5m --evaluation-frequency 5m --description "Plus de 5 erreurs serveur en 5 minutes" -o none
az identity create -n id-github-repario -g $RG -l $REGION -o none
az identity federated-credential create -n github-main --identity-name id-github-repario -g $RG --issuer https://token.actions.githubusercontent.com --subject "$DEPOT" --audiences api://AzureADTokenExchange -o none
sleep 20
az role assignment create --role "Website Contributor" --assignee-object-id "$(az identity show -n id-github-repario -g $RG --query principalId -o tsv)" --assignee-principal-type ServicePrincipal --scope "$(az group show -n $RG --query id -o tsv)" -o none
echo "AZURE_CLIENT_ID $(az identity show -n id-github-repario -g $RG --query clientId -o tsv)"
echo "TERMINE"
