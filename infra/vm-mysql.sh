#!/bin/bash
# Exécuté sur la VM : installe MySQL, une base et un compte par microservice, une sauvegarde quotidienne
set -e
MDP_U=$1; MDP_I=$2
export DEBIAN_FRONTEND=noninteractive
[ -f /swapfile ] || { fallocate -l 1G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; }
apt-get update -q; apt-get install -y -q mysql-server
printf '[mysqld]\nbind-address=127.0.0.1,10.0.1.4\nmysqlx=0\nrequire_secure_transport=ON\n' > /etc/mysql/mysql.conf.d/zz-repario.cnf
systemctl restart mysql
mysql <<SQL
CREATE DATABASE IF NOT EXISTS utilisateurs CHARACTER SET utf8mb4;
CREATE DATABASE IF NOT EXISTS interventions CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'svc_utilisateurs'@'10.0.2.%';
CREATE USER IF NOT EXISTS 'svc_interventions'@'10.0.2.%';
ALTER USER 'svc_utilisateurs'@'10.0.2.%' IDENTIFIED BY '$MDP_U';
ALTER USER 'svc_interventions'@'10.0.2.%' IDENTIFIED BY '$MDP_I';
GRANT ALL ON utilisateurs.* TO 'svc_utilisateurs'@'10.0.2.%';
GRANT ALL ON interventions.* TO 'svc_interventions'@'10.0.2.%';
SQL
printf '#!/bin/bash\nset -e -o pipefail\numask 077\nmysqldump --single-transaction --databases utilisateurs interventions | gzip > /var/backups/repario-$(date +%%u).sql.gz\n' > /etc/cron.daily/repario
chmod +x /etc/cron.daily/repario; /etc/cron.daily/repario
ls -l /var/backups/repario-*; ss -ltn | grep 3306; echo MYSQL PRET
