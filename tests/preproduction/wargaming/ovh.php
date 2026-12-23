<?php
declare(strict_types=1);
// Sonde ponctuelle sur l'hébergement technique. L'appel web ne contient
// aucun identifiant, n'accepte aucun paramètre et ne renvoie aucun résultat.
require_once __DIR__ . '/fournisseur.php';

if (PHP_SAPI === 'cli') return;
ini_set('display_errors', '0');
ini_set('log_errors', '0');
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');
http_response_code(404);
$fin = 0;
$nom = 'FERME';
if (time() >= $fin || ($_SERVER['HTTP_HOST'] ?? '') !== $nom ||
    ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' || ($_SERVER['QUERY_STRING'] ?? '') !== '' ||
    (string)($_SERVER['CONTENT_LENGTH'] ?? '0') !== '0' || isset($_SERVER['HTTP_TRANSFER_ENCODING'])) exit;
$base = basename(__DIR__);
if (!preg_match('/^mpp-verif-[a-f0-9]{32}$/D',$base) || basename(dirname(__DIR__)) !== 'www') exit;
umask(0077);
$prive = dirname(__DIR__,2) . '/' . $base;
$entree = $prive . '/demande';
$sortie = $prive . '/bilan';
if (!is_dir($prive) || is_link($prive) || realpath($prive) !== $prive) exit;
// Contrôle avant transfert. Seul un dossier neuf doté du marqueur SFTP
// attendu peut être préparé. Le résultat privé est relu par le pilote SFTP.
if (!is_file($entree)) {
    $test = $prive . '/test';
    if (!is_file($test) || is_link($test) ||
        @file_get_contents($test, false, null, 0, 64) !== $base) exit;
    if (!@chmod($prive, 0700)) exit;
    clearstatcache(true, $prive);
    if ((fileperms($prive) & 0777) !== 0700) exit;
    $pret = @fopen($prive.'/pret', 'x');
    if ($pret) {
        fwrite($pret, $base);
        fclose($pret);
    }
    exit;
}
if (is_link($entree) || (fileperms($prive) & 0777) !== 0700 ||
    @file_get_contents($prive.'/pret', false, null, 0, 64) !== $base) exit;
$garde = @fopen($prive.'/verrou','x');
if (!$garde) exit;
fclose($garde);
$phase = 'lecture';
try {
    $texte = @file_get_contents($entree,false,null,0,512);
    if (!@unlink($entree) || !$texte) throw new RuntimeException('lecture');
    $entreeJson = json_decode($texte,true,6,JSON_THROW_ON_ERROR);
    unset($texte);
    $cle = $entreeJson['cle'] ?? null;
    $numero = $entreeJson['numero'] ?? null;
    unset($entreeJson);
    if (!is_int($numero) || !is_string($cle) || !preg_match('/^[a-f0-9]{32}$/iD',$cle)) {
        throw new RuntimeException('lecture');
    }
    $resultat = verifierMpp($numero, static function ($methode, $args) use ($cle,&$phase) {
        $phase = $methode === 'clans/list' ? 'annuaire' : 'membre';
        return apiMpp($methode,$args,$cle);
    });
    if (time() >= $fin) throw new RuntimeException('delai');
} catch (Throwable $e) {
    $motifs = ['transport','fournisseur','lecture','compte','annuaire','clan','hors_clan','grade','delai'];
    $resultat = ['echec'=>in_array($e->getMessage(),$motifs,true) ? $e->getMessage() : 'interne','phase'=>$phase];
} finally {
    unset($cle, $texte, $entreeJson);
}
$flux = @fopen($sortie,'x');
if ($flux) {
    fwrite($flux,json_encode($resultat,JSON_THROW_ON_ERROR));
    fclose($flux);
}
exit;
