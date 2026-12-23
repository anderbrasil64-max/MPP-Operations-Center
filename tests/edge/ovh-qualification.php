<?php
declare(strict_types=1);
// Les identités sont inventées à chaque exécution, sans trafic réseau.
if (PHP_SAPI !== 'cli') exit;
require __DIR__.'/../preproduction/wargaming/ovh.php';
$n = random_int(10000000,20000000);
$id = random_int(1000000,2000000);
$clan = ['clan_id'=>$id,'tag'=>'-MPP1','name'=>'MEME PAS PEUR COMPETITION'];
$membre = ['account_id'=>$n,'clan'=>$clan,'role'=>'personnel_officer','autre'=>'inutile'];
$tests = [
    [[$clan],[$n=>$membre],null],
    [[],[$n=>$membre],'annuaire'],
    [[$clan,$clan],[$n=>$membre],'annuaire'],
    [[array_replace($clan,['name'=>'Autre'])],[$n=>$membre],'clan'],
    [[$clan],[$n=>null],'hors_clan'],
    [[$clan],[$n+1=>$membre],'fournisseur'],
    [[$clan],[$n=>array_replace($membre,['account_id'=>$n+1])],'fournisseur'],
    [[$clan],[$n=>array_replace_recursive($membre,['clan'=>['clan_id'=>$id+1]])],'hors_clan'],
    [[$clan],[$n=>array_replace_recursive($membre,['clan'=>['tag'=>'AUTRE']])],'hors_clan'],
    [[$clan],[$n=>array_replace($membre,['role'=>null])],'grade']
];
foreach ($tests as [$liste,$fiche,$erreur]) {
    try {
        $r = verifierMpp($n, static function ($api,$champs) use ($liste,$fiche,$n) {
            if ($api==='clans/list' && $champs['search']==='-MPP1') return $liste;
            if ($api==='clans/accountinfo' && $champs['account_id']===$n) return $fiche;
            throw new LogicException('Appel non prévu');
        });
        if ($erreur !== null || $r['clan']!==$id || $r['numero']!==$n ||
            isset($r['rep']['data'][$n]['autre']) || isset($r['rep']['data'][$n]['clan']['name'])) {
            throw new LogicException('Contrat de réponse');
        }
    } catch (RuntimeException $e) {
        if (!$erreur || $e->getMessage() !== $erreur) throw $e;
    }
}
echo count($tests)." contrôles PHP réussis.\n";
