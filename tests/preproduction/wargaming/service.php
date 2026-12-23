<?php
declare(strict_types=1);
require_once __DIR__ . '/fournisseur.php';

function verifierFormatMpp(bool $ok): void {
    if (!$ok) throw new RuntimeException('refus');
}

function signerMpp(string $sens, string $texte, string $secret): string {
    verifierFormatMpp(preg_match('/^[0-9a-f]{64}$/D', $secret) === 1);
    return hash_hmac('sha256', "mpp/v1/$sens\n" . $texte, hex2bin($secret));
}

// Un seul registre partagé par les instances PHP et Edge. Jamais de numéro
// de joueur, de réponse OpenID ou de clé dans le registre. Aucun appel réseau
// pendant le verrou. L'écriture par renommage évite un registre tronqué.
function reserverMpp(string $dir, array $valeurs, int $instant): void {
    $registre = $dir . '/empreintes';
    $garde = $dir . '/verrou';
    verifierFormatMpp(!is_link($registre) && !is_link($garde));
    $f = fopen($garde, 'c+b');
    verifierFormatMpp($f !== false);
    $temp = null;
    try {
        verifierFormatMpp(flock($f, LOCK_EX | LOCK_NB));
        clearstatcache(true, $registre);
        $stock = [];
        if (is_file($registre)) {
            verifierFormatMpp(filesize($registre) <= 131072);
            $stock = json_decode(file_get_contents($registre), true, 4, JSON_THROW_ON_ERROR);
            verifierFormatMpp(is_array($stock));
        }
        $seconde = $minute = 0;
        foreach ($stock as $cle => $date) {
            verifierFormatMpp(is_int($date) && $date <= $instant + 30);
            if ($instant - $date >= 360) unset($stock[$cle]);
            elseif (str_starts_with($cle, 'r')) {
                if ($date >= $instant) $seconde++;
                if ($instant - $date < 60) $minute++;
            }
        }
        verifierFormatMpp($seconde < 4 && $minute < 40);
        foreach ($valeurs as $i => $valeur) {
            $cle = ($i === 0 ? 'r' : 'p') . hash('sha256', $valeur);
            verifierFormatMpp(!isset($stock[$cle]));
            $stock[$cle] = $instant;
        }
        $temp = $dir . '/etat-' . bin2hex(random_bytes(12));
        $donnees = json_encode($stock, JSON_THROW_ON_ERROR);
        verifierFormatMpp(file_put_contents($temp, $donnees) === strlen($donnees));
        verifierFormatMpp(rename($temp, $registre));
        $temp = null;
    } finally {
        if ($temp !== null && is_file($temp)) unlink($temp);
        fclose($f);
    }
}

function traiterMpp(string $texte, string $signature, string $secret, int $clan,
    string $dir, callable $lire, int $instant): array {
    verifierFormatMpp(strlen($texte) <= 512 &&
        hash_equals(signerMpp('demande', $texte, $secret), $signature));
    $p = json_decode($texte, true, 3, JSON_THROW_ON_ERROR);
    verifierFormatMpp(is_array($p) && array_is_list($p) && count($p) === 7 &&
        json_encode($p, JSON_THROW_ON_ERROR) === $texte);
    [$etape, $date, $id, $numero, $attendu, $defi, $trace] = $p;
    verifierFormatMpp(is_int($date) && abs($date - $instant) <= 30 &&
        is_string($id) && preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/D', $id) &&
        is_int($numero) && $numero > 0 && $numero < 10000000000 &&
        $attendu === $clan && $clan > 0 && $clan < 10000000000);
    $cles = [$id];
    if (in_array($etape, ['connexion', 'reconnexion'], true)) {
        verifierFormatMpp(is_string($defi) && is_string($trace) && $defi !== $trace &&
            preg_match('/^[0-9a-f]{64}$/D', $defi) && preg_match('/^[0-9a-f]{64}$/D', $trace));
        $cles[] = $defi;
        $cles[] = $trace;
    } else {
        verifierFormatMpp(in_array($etape, ['depot', 'validation'], true) &&
            $defi === '' && $trace === '');
    }
    reserverMpp($dir, $cles, $instant);
    try {
        $m = verifierMpp($numero, $lire, $clan);
    } catch (RuntimeException $erreur) {
        if ($erreur->getMessage() !== 'hors_clan') throw $erreur;
        // Une fiche de clan vide est ambiguë. Exiger une seconde source
        // positive pour le même compte avant de signaler une sortie du clan.
        $comptes = $lire('account/info', ['account_id'=>$numero,'fields'=>'account_id,clan_id']);
        $fiche = $comptes[$numero] ?? null;
        verifierFormatMpp(count($comptes) === 1 && is_array($fiche) &&
            ($fiche['account_id'] ?? null) === $numero && array_key_exists('clan_id', $fiche));
        $actuel = $fiche['clan_id'];
        verifierFormatMpp($actuel === null || (is_int($actuel) && $actuel > 0 && $actuel !== $clan));
        $message = json_encode([$id,time(),$numero,$clan,'hors_clan',null],JSON_THROW_ON_ERROR);
        return [$message, signerMpp('reponse', $message, $secret)];
    }
    $role = $m['rep']['data'][$numero]['role'];
    verifierFormatMpp(in_array($role, ['commander', 'executive_officer', 'personnel_officer',
        'combat_officer', 'intelligence_officer', 'quartermaster', 'recruitment_officer',
        'junior_officer', 'private', 'recruit', 'reservist'], true));
    $message = json_encode([$id, time(), $numero, $clan, '-MPP1', $role], JSON_THROW_ON_ERROR);
    return [$message, signerMpp('reponse', $message, $secret)];
}
