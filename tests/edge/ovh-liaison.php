<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') exit;
require_once __DIR__ . '/../preproduction/wargaming/service.php';
umask(0077);
$dir = sys_get_temp_dir() . '/controle-mpp-' . bin2hex(random_bytes(12));
if (!mkdir($dir, 0700)) throw new LogicException('Dossier');
$instant = time();
$secret = bin2hex(random_bytes(32));
$n = random_int(10000000, 20000000);
$id = random_int(1000000, 2000000);
$clan = ['clan_id'=>$id,'tag'=>'-MPP1','name'=>'MEME PAS PEUR COMPETITION'];
$role = 'personnel_officer';
$lectures = 0;
$lire = static function ($api,$champs) use ($clan,$n,&$role,&$lectures) {
    $lectures++;
    if ($api === 'clans/list') return [$clan];
    if ($api === 'clans/accountinfo' && $champs['account_id'] === $n) {
        return [$n=>['account_id'=>$n,'clan'=>$clan,'role'=>$role]];
    }
    throw new LogicException('Appel non prévu');
};
function aleaMpp(): string {return bin2hex(random_bytes(32));}
function idMpp(): string {
    return sprintf('%s-%s-4%s-8%s-%s', bin2hex(random_bytes(4)), bin2hex(random_bytes(2)),
        substr(aleaMpp(),0,3), substr(aleaMpp(),0,3), bin2hex(random_bytes(6)));
}
$origine = ['connexion', $instant, idMpp(), $n, $id, aleaMpp(), aleaMpp()];
$total = 0;
$test = static function ($p, $ok = false, $alterer = false) use ($dir,$secret,$id,$n,$lire,&$instant,&$total) {
    $texte = json_encode($p, JSON_THROW_ON_ERROR);
    $signature = $alterer ? aleaMpp() : signerMpp('demande',$texte,$secret);
    try {
        [$rep,$mac] = traiterMpp($texte,$signature,$secret,$id,$dir,$lire,$instant);
        $r = json_decode($rep, true, 4, JSON_THROW_ON_ERROR);
        if (!$ok || !hash_equals(signerMpp('reponse',$rep,$secret),$mac) || $r[0] !== $p[2] ||
            array_slice($r,2) !== [$n,$id,'-MPP1','personnel_officer']) throw new LogicException('Contrat');
    } catch (RuntimeException $e) {
        if ($ok || $e->getMessage() !== 'refus') throw $e;
    }
    $total++;
};
try {
    $test($origine,false,true);
    foreach ([[0=>'autre'],[1=>$instant-31],[1=>$instant+31],[2=>'invalide'],
        [3=>0],[4=>$id+1],[5=>''],[6=>$origine[5]],[7=>1],[0=>'depot']] as $dif) {
        $test(array_replace($origine,$dif));
    }
    if ($lectures !== 0) throw new LogicException('Appel trop tôt');
    $test($origine,true);
    $test($origine);
    $test(array_replace($origine,[2=>idMpp(),5=>aleaMpp()]));
    $test(array_replace($origine,[2=>idMpp(),6=>aleaMpp()]));
    if ($lectures !== 2) throw new LogicException('Rejeu');
    foreach (['depot','validation'] as $etape) $test([$etape,$instant,idMpp(),$n,$id,'',''],true);
    $test(['reconnexion',$instant,idMpp(),$n,$id,aleaMpp(),aleaMpp()],true);
    $test(['depot',$instant,idMpp(),$n,$id,'','']);
    if ($lectures !== 8) throw new LogicException('Limite dépassée');
    $instant++;
    $role = 'admin';
    $test(['depot',$instant,idMpp(),$n,$id,'','']);
    $role = 'personnel_officer';
    $instant += 361;
    $test(['depot',$instant,idMpp(),$n,$id,'',''],true);
    $etat = file_get_contents($dir . '/empreintes');
    if (count(json_decode($etat,true)) !== 1 || str_contains($etat,$secret) ||
        str_contains($etat,$origine[5])) throw new LogicException('Conservation');
    foreach ([[null,true],[$id+1,true],[$id,false],['invalide',false],[0,false],['incomplet',false]] as [$actuel,$ok]) {
        $instant+=2;
        $depart = static function ($api,$champs) use ($clan,$n,$actuel) {
            if ($api === 'clans/list') return [$clan];
            if ($api === 'clans/accountinfo') return [$n=>null];
            if ($api !== 'account/info' || $champs['account_id'] !== $n) throw new LogicException('Compte');
            return [$n=> $actuel==='incomplet' ? ['account_id'=>$n] : ['account_id'=>$n,'clan_id'=>$actuel]];
        };
        $requete = idMpp();
        $corps=json_encode(['validation',$instant,$requete,$n,$id,'',''],JSON_THROW_ON_ERROR);
        try {
            [$rep,$mac]=traiterMpp($corps,signerMpp('demande',$corps,$secret),$secret,$id,$dir,$depart,$instant);
            $r=json_decode($rep,true,4,JSON_THROW_ON_ERROR);
            if (!$ok || !hash_equals(signerMpp('reponse',$rep,$secret),$mac) || $r[0]!==$requete ||
                array_slice($r,2)!==[$n,$id,'hors_clan',null]) throw new LogicException('Sortie');
        } catch (RuntimeException $e) {
            if ($ok || $e->getMessage()!=='refus') throw $e;
        }
        $total++;
    }
    file_put_contents($dir . '/empreintes','null');
    $test(['depot',$instant,idMpp(),$n,$id,'','']);
    echo $total." contrôles de liaison PHP réussis.\n";
} finally {
    foreach (['empreintes','verrou'] as $nom) {
        if (is_file($dir.'/'.$nom)) unlink($dir.'/'.$nom);
    }
    rmdir($dir);
}
