<?php
declare(strict_types=1);
// Sonde ponctuelle sur l'hébergement technique. L'appel web ne contient
// aucun identifiant, n'accepte aucun paramètre et ne renvoie aucun résultat.
function apiMpp(string $methode, array $champs, string $cle): array {
    $recu = '';
    $h = curl_init('https://api.worldoftanks.eu/wot/' . $methode . '/');
    if (!$h) throw new RuntimeException('transport');
    curl_setopt_array($h, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => http_build_query(['application_id'=>$cle] + $champs),
        CURLOPT_SSL_VERIFYPEER => true, CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_FOLLOWLOCATION => false, CURLOPT_IPRESOLVE => CURL_IPRESOLVE_V4,
        CURLOPT_TIMEOUT => 8, CURLOPT_CONNECTTIMEOUT => 4,
        CURLOPT_USERAGENT => 'MPP-Qualification/1.0',
        CURLOPT_WRITEFUNCTION => static function ($h, string $bloc) use (&$recu): int {
            if (strlen($recu) + strlen($bloc) > 65536) return 0;
            $recu .= $bloc;
            return strlen($bloc);
        }
    ]);
    if (!curl_exec($h) || curl_getinfo($h, CURLINFO_RESPONSE_CODE) !== 200) {
        throw new RuntimeException('transport');
    }
    $json = json_decode($recu, true, 16, JSON_THROW_ON_ERROR);
    if (($json['status'] ?? '') !== 'ok' || !is_array($json['data'] ?? null)) {
        throw new RuntimeException('fournisseur');
    }
    return $json['data'];
}

function verifierMpp(int $numero, callable $lire): array {
    if ($numero <= 0 || $numero > 9999999999) throw new RuntimeException('compte');
    // La recherche du clan est indépendante de la réponse sur le joueur.
    $liste = $lire('clans/list', ['search'=>'-MPP1', 'fields'=>'clan_id,tag,name', 'limit'=>100]);
    $correspondances = [];
    foreach ($liste as $c) {
        if (($c['tag'] ?? '') === '-MPP1') $correspondances[] = $c;
    }
    if (count($correspondances) !== 1) throw new RuntimeException('annuaire');
    $clan = $correspondances[0];
    $nom = trim((string) ($clan['name'] ?? ''));
    if (!is_int($clan['clan_id'] ?? null) || $clan['clan_id'] <= 0 ||
        !preg_match('/^M[EÊ]ME\s+PAS\s+PEUR\s+COMP[EÉ]TITION$/iuD', $nom)) {
        throw new RuntimeException('clan');
    }
    $donnees = $lire('clans/accountinfo', [
        'account_id'=>$numero, 'fields'=>'account_id,role,clan.clan_id,clan.tag'
    ]);
    $m = $donnees[$numero] ?? null;
    if (count($donnees) !== 1 || ($m['account_id'] ?? null) !== $numero ||
        ($m['clan']['clan_id'] ?? null) !== $clan['clan_id'] ||
        ($m['clan']['tag'] ?? null) !== '-MPP1') throw new RuntimeException('hors_clan');
    if (!is_string($m['role'] ?? null) || !preg_match('/^[a-z_]{1,32}$/D', $m['role'])) {
        throw new RuntimeException('grade');
    }
    // Ne jamais sérialiser la réponse brute du fournisseur.
    return ['date'=>time()*1000, 'clan'=>$clan['clan_id'], 'numero'=>$numero,
        'rep'=>['status'=>'ok','data'=>[(string)$numero=>[
            'account_id'=>$numero, 'role'=>$m['role'],
            'clan'=>['clan_id'=>$m['clan']['clan_id'], 'tag'=>'-MPP1']
        ]]]];
}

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
