<?php
declare(strict_types=1);
// Seul fichier public, sous /mpp-clan-v1/index.php. Le nom est fixé à
// l'installation. Il ne provient jamais d'un paramètre ou d'un proxy client.
ini_set('display_errors', '0');
ini_set('log_errors', '0');
umask(0077);
http_response_code(404);
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');
header('X-Content-Type-Options: nosniff');
$hote = 'FERME';
if (!preg_match('/^[a-z0-9]{2,30}\.cluster[0-9]{1,4}\.hosting\.ovh\.net$/D', $hote) ||
    ($_SERVER['HTTP_HOST'] ?? '') !== $hote ||
    !in_array($_SERVER['HTTPS'] ?? '', ['on','1'], true) ||
    ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' ||
    ($_SERVER['REQUEST_URI'] ?? '') !== '/mpp-clan-v1/' ||
    ($_SERVER['CONTENT_TYPE'] ?? '') !== 'application/json' ||
    !preg_match('/^[1-9][0-9]{0,2}$/D', $_SERVER['CONTENT_LENGTH'] ?? '') ||
    (int)$_SERVER['CONTENT_LENGTH'] > 512 || isset($_SERVER['HTTP_TRANSFER_ENCODING']) ||
    isset($_SERVER['HTTP_ORIGIN']) ||
    !preg_match('/^[a-f0-9]{64}$/D', $_SERVER['HTTP_X_MPP_SIGNATURE'] ?? '') ||
    basename(dirname(__DIR__)) !== 'www' || basename(__DIR__) !== 'mpp-clan-v1') exit;
$dir = dirname(__DIR__, 2) . '/mpp-clan-v1';
try {
    if (is_link($dir) || realpath($dir) !== $dir || (fileperms($dir) & 0777) !== 0700) exit;
    $fic = $dir . '/configuration';
    if (!is_file($fic) || is_link($fic) || (fileperms($fic) & 0777) !== 0600) exit;
    $config = json_decode(file_get_contents($fic, false, null, 0, 512), true, 3, JSON_THROW_ON_ERROR);
    $cle = $config['application'];
    if (!preg_match('/^[0-9a-f]{32}$/iD', $cle)) exit;
    $texte = file_get_contents('php://input', false, null, 0, 513);
    if (strlen($texte) !== (int)$_SERVER['CONTENT_LENGTH']) exit;
    require_once $dir . '/service.php';
    [$reponse, $signature] = traiterMpp($texte, $_SERVER['HTTP_X_MPP_SIGNATURE'],
        $config['liaison'], $config['clan'], $dir,
        static fn($m, $args) => apiMpp($m, $args, $cle), time());
    header('Content-Type: application/json');
    header('X-Mpp-Signature: ' . $signature);
    http_response_code(200);
    echo $reponse;
} catch (Throwable) {
    http_response_code(404);
}
