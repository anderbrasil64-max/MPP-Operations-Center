<?php
declare(strict_types=1);
// Bibliothèque privée. Seule la fiche minimale de clan est restituée.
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
        CURLOPT_USERAGENT => 'MPP-Operations-Center/1.1',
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

function verifierMpp(int $numero, callable $lire, ?int $attendu = null): array {
    if ($numero <= 0 || $numero > 9999999999) throw new RuntimeException('compte');
    // La recherche du clan est indépendante de la réponse sur le joueur.
    $clan = identifierClanMpp($lire);
    if ($attendu !== null && $clan['clan_id'] !== $attendu) throw new RuntimeException('clan');
    return membreMpp($numero, $clan, $lire);
}

function identifierClanMpp(callable $lire): array {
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
    return $clan;
}

function membreMpp(int $numero, array $clan, callable $lire): array {
    $donnees = $lire('clans/accountinfo', [
        'account_id'=>$numero, 'fields'=>'account_id,role,clan.clan_id,clan.tag'
    ]);
    $m = $donnees[$numero] ?? null;
    if (count($donnees) !== 1 || !array_key_exists($numero, $donnees) ||
        ($m !== null && (!is_array($m) || ($m['account_id'] ?? null) !== $numero))) {
        throw new RuntimeException('fournisseur');
    }
    if (($m['clan']['clan_id'] ?? null) !== $clan['clan_id'] ||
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
