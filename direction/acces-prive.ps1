#requires -Version 7.3
# Assistant local. Les saisies et jetons restent dans la mémoire du processus.
param(
 [Parameter(Mandatory)][string]$Projet,
 [Parameter(Mandatory)][string]$EmpreinteAdresse,
 [Parameter(Mandatory)][string]$Dossier,
 [ValidateSet('inscription','connexion','confirmation','controle','direction','essai')][string]$Mode='connexion'
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'decisions.ps1')
$ProgressPreference='SilentlyContinue'
$VerbosePreference='SilentlyContinue'
if($Projet -cnotmatch '^[a-z0-9]{20}$' -or $EmpreinteAdresse -cnotmatch '^[a-f0-9]{64}$'){throw 'Configuration privée invalide.'}
$racine="https://$Projet.supabase.co"
$configuration=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\js\config.js'))
if(-not $configuration.Contains('supabaseUrl: "'+$racine+'"')){throw 'Projet incorrect.'}
$publique=[regex]::Match($configuration,'supabasePublishableKey:\s*"([^"]+)"').Groups[1].Value
if(!$publique.StartsWith('sb_publishable_')){throw 'Clé publique manquante.'}
$etat=Join-Path (Resolve-Path -LiteralPath $Dossier).Path 'poste.etat'
$pret=Join-Path $Dossier 'service.pret'
function Marquer-EtapeMpp([string]$statut){
 if($statut -cmatch '^[a-z_0-9]{2,56}$'){[IO.File]::WriteAllText($etat,$statut)}
}
function Calculer-EmpreinteMpp([string]$adresse) {
 return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($adresse.Trim().ToLowerInvariant()))).ToLowerInvariant()
}
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName System.Net.Http
$transport=[Net.Http.HttpClientHandler]::new()
$transport.AllowAutoRedirect=$false
$transport.UseCookies=$false
$http=[Net.Http.HttpClient]::new($transport)
$http.Timeout=[TimeSpan]::FromSeconds(32)
$http.MaxResponseContentBufferSize=1048576
$script:session=$null
$script:acteur=''
$script:facteur=''
$script:phase=''
$script:fin=[DateTime]::UtcNow.AddMinutes(25)
$script:probleme=''
$script:dejaEnvoye=$false
$script:bloque=$false
function Appeler-ServiceMpp([string]$route,$corps,[string]$preuve=''){
 if($Mode -eq 'essai'){throw 'Réseau désactivé.'}
 if($route -cnotmatch '^/(?:auth/v1/(?:signup|verify|user|logout\?scope=local|token\?grant_type=password|factors(?:/[a-f0-9-]{36}/(?:challenge|verify))?)|functions/v1/mpp-direction-session(?:/(?:controle|direction))?)$'){throw 'Adresse refusée.'}
 $methode=if($null -eq $corps){[Net.Http.HttpMethod]::Get}else{[Net.Http.HttpMethod]::Post}
 $req=[Net.Http.HttpRequestMessage]::new($methode,$racine+$route)
 $rep=$null
 $script:probleme=''
 try{
   $req.Headers.Add('apikey',$publique)
   if($preuve){$req.Headers.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$preuve)}
   if($null -ne $corps){$req.Content=[Net.Http.StringContent]::new(($corps|ConvertTo-Json -Compress -Depth 4),[Text.Encoding]::UTF8,'application/json')}
   $rep=$http.SendAsync($req).GetAwaiter().GetResult()
   if($rep.Content.Headers.ContentLength -gt 1048576){throw 'Réponse trop grande.'}
   $texte=$rep.Content.ReadAsStringAsync().GetAwaiter().GetResult()
   if(!$rep.IsSuccessStatusCode){
     $script:probleme='http_'+[int]$rep.StatusCode
     try{
       $raison=($texte|ConvertFrom-Json).error_code
       if($raison -cin @('email_address_not_authorized','over_email_send_rate_limit','email_not_confirmed','invalid_credentials','user_already_exists','email_exists','weak_password','mfa_verification_failed','otp_expired','mfa_totp_enroll_not_enabled','mfa_factor_name_conflict','over_request_rate_limit','unexpected_failure','validation_failed','mfa_factor_not_found')){$script:probleme=$raison}
     }catch{}
     throw 'Refus du service.'
   }
   if($texte){return ($texte|ConvertFrom-Json -Depth 12)}
   return $null
 } finally {if($rep){$rep.Dispose()};$req.Dispose()}
}
function Retirer-SessionMpp {
 $p=$script:session
 $script:session=$null
 if($p){try{$null=Appeler-ServiceMpp '/auth/v1/logout?scope=local' @{} $p}catch{Marquer-EtapeMpp 'deconnexion_a_verifier'}}
}
function Construire-ImageMpp([string]$uri){
 # Encodage local du QR par le composant livré avec npm. Aucune URL en argument.
 if(!$uri.StartsWith('otpauth://totp/') -or $uri.Length -gt 1500){throw 'Provisionnement invalide.'}
 $node='C:\Program Files\nodejs\node.exe'
 $lib='C:\Program Files\nodejs\node_modules\npm\node_modules\qrcode-terminal\vendor'
 $options=[Diagnostics.ProcessStartInfo]::new($node)
 $options.Environment.Clear()
 $options.Environment['SystemRoot']=$env:SystemRoot
 $options.Environment['WINDIR']=$env:WINDIR
 $options.UseShellExecute=$false
 $options.CreateNoWindow=$true
 $options.RedirectStandardInput=$true
 $options.RedirectStandardOutput=$true
 $options.RedirectStandardError=$true
 $options.WorkingDirectory=$lib
 foreach($a in @('--permission',"--allow-fs-read=$lib",'-e','const Q=require("./QRCode");const q=new Q(-1,require("./QRCode/QRErrorCorrectLevel").M);q.addData(require("node:fs").readFileSync(0,"utf8"));q.make();process.stdout.write(q.modules.map(row=>row.map(x=>+x).join("")).join("\n"))')){$options.ArgumentList.Add($a)}
 $proc=[Diagnostics.Process]::Start($options)
 try {
   $lecture=$proc.StandardOutput.ReadToEndAsync()
   $proc.StandardInput.Write($uri)
   $proc.StandardInput.Close()
   if(!$proc.WaitForExit(7000) -or $proc.ExitCode -ne 0){throw 'QR indisponible.'}
   $lignes=$lecture.Result.Split([char]10)
   $n=$lignes.Length
   if($n -lt 21 -or $n -gt 177){throw 'QR inattendu.'}
   $taille=$n+8
   $pixels=[byte[]]::new($taille*$taille)
   [Array]::Fill[byte]($pixels,255)
   for($y=0;$y -lt $n;$y++){
     if($lignes[$y].Length -ne $n -or $lignes[$y] -cnotmatch '^[01]+$'){throw 'QR incorrect.'}
     for($x=0;$x -lt $n;$x++){if($lignes[$y][$x] -eq '1'){$pixels[($y+4)*$taille+$x+4]=0}}
   }
   $image=[Windows.Media.Imaging.BitmapSource]::Create($taille,$taille,96,96,[Windows.Media.PixelFormats]::Gray8,$null,$pixels,$taille)
   $image.Freeze()
   [array]::Clear($pixels)
   return $image
 } finally{$proc.Dispose()}
}
[xml]$xaml=@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="MPP   ·   Administration privée" WindowStartupLocation="CenterScreen" Width="528" SizeToContent="Height" MinWidth="420" MaxHeight="820" Background="#F4F7FC" Foreground="#122D48" FontFamily="Segoe UI" FontSize="15">
 <ScrollViewer VerticalScrollBarVisibility="Auto">
 <StackPanel Margin="30,25">
   <TextBlock Text="MPP    /    ADMINISTRATION PRIVÉE" Foreground="#1461A6" FontWeight="SemiBold" FontSize="12"/>
   <TextBlock Name="titre" FontSize="25" FontWeight="SemiBold" TextWrapping="Wrap" Margin="0,6,0,9"/>
   <TextBlock Name="aide" TextWrapping="Wrap" LineHeight="22"/>
   <StackPanel Name="adresse" Visibility="Collapsed">
    <Label Target="{Binding ElementName=mail}" Content="_Adresse Gmail réservée" Margin="0,12,0,0"/>
    <TextBox Name="mail" Padding="9" MaxLength="180" IsUndoEnabled="False"/>
   </StackPanel>
   <Image Name="qr" Width="245" Height="245" Visibility="Collapsed" RenderOptions.BitmapScalingMode="NearestNeighbor" Margin="0,10"/>
   <StackPanel Name="saisie" Visibility="Collapsed">
    <Label Name="label" Target="{Binding ElementName=secret}" Margin="0,9,0,0"/>
    <PasswordBox Name="secret" Padding="9" MaxLength="512"/>
   </StackPanel>
   <StackPanel Name="confirmer" Visibility="Collapsed">
    <Label Content="Confirmer le mot de _passe" Target="{Binding ElementName=confirmation}" Margin="0,8,0,0"/>
    <PasswordBox Name="confirmation" Padding="9" MaxLength="256"/>
   </StackPanel>
   <TextBlock Name="avis" TextWrapping="Wrap" Foreground="#943216" Margin="0,10,0,0"/>
   <Button Name="suite" Background="#105795" Foreground="White" Padding="12" Margin="0,8,0,0" IsDefault="True" FontWeight="SemiBold"/>
   <Button Name="autre" Background="Transparent" BorderThickness="0" Foreground="#105795" Visibility="Collapsed" Padding="8" Margin="0,4"/>
   <TextBlock TextWrapping="Wrap" FontSize="12" Foreground="#485D76" Margin="0,13,0,0" Text="Sur ce PC uniquement. Ne partage ni lien, ni QR code, ni code temporaire. Aucune connexion Wargaming nécessaire."/>
 </StackPanel>
 </ScrollViewer>
</Window>
'@
$fenetre=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($xaml))
$ui=@{}
foreach($nom in @('titre','aide','adresse','mail','qr','saisie','label','secret','confirmer','confirmation','avis','suite','autre')){$ui[$nom]=$fenetre.FindName($nom)}
function Presenter-AccesMpp([string]$phase){
 if($Mode -in @('controle','direction') -and $phase -notin @('connexion','code','valide','termine','interrompu')){throw 'Écran indisponible.'}
 $script:phase=$phase
 $ui.secret.Clear()
 $ui.confirmation.Clear()
 $ui.avis.Text=''
 $ui.mail.Text=''
 foreach($n in @('adresse','qr','saisie','confirmer','autre')){$ui[$n].Visibility='Collapsed'}
 if($phase -ne 'facteur'){$ui.qr.Source=$null}
 $ui.suite.Visibility='Visible'
 $ui.secret.MaxLength=256
 switch($phase){
 'inscription' {
    $ui.titre.Text='Créer ton accès privé'
    $ui.aide.Text='Utilise l''adresse Gmail réservée à l''administration. Choisis un mot de passe unique de 12 caractères ou plus et garde-le dans ton gestionnaire de mots de passe.'
    $ui.adresse.Visibility='Visible'
    $ui.saisie.Visibility='Visible'
    $ui.label.Content='Nouveau mot de passe'
    $ui.confirmer.Visibility='Visible'
    $ui.suite.Content='Créer mon accès et recevoir l''e-mail'
    $ui.autre.Content='J''ai déjà créé mon compte'
    $ui.autre.Visibility='Visible'
    $null=$ui.mail.Focus()
 }
 'connexion' {
    $ui.titre.Text='Ouvrir une session privée'
    $ui.aide.Text='Indique ton adresse Gmail réservée et ton mot de passe MPP. La vérification en deux étapes se fera ensuite.'
    $ui.adresse.Visibility='Visible'
    $ui.saisie.Visibility='Visible'
    $ui.label.Content='Mot de passe privé'
    $ui.suite.Content='Continuer'
    if($Mode -eq 'direction'){
       $ui.titre.Text='Accéder à la direction'
       $ui.aide.Text='Connecte-toi avec ton adresse privée et ton mot de passe MPP. Ton second facteur est obligatoire pour consulter les demandes.'
    }elseif($Mode -eq 'controle'){
       $ui.titre.Text='Vérifier mon accès administrateur'
       $ui.aide.Text='Connecte-toi avec ton adresse privée et ton mot de passe MPP. Après le code de ton application, le serveur vérifiera ta fiche personnelle puis fermera la session. Aucune décision ne sera prise.'
       $ui.suite.Content='Continuer vers le second facteur'
    }else{
       $ui.autre.Content='J''ai reçu le lien de confirmation'
       $ui.autre.Visibility='Visible'
    }
    $null=$ui.mail.Focus()
 }
 'confirmation' {
    $ui.titre.Text='Confirmer ton e-mail'
    $ui.aide.Text='Dans l''e-mail de Supabase, fais un clic droit sur le bouton de confirmation, puis « Copier l''adresse du lien ». Colle ce lien ici avec Ctrl + V. Si tu as déjà cliqué sur le bouton, utilise l''autre option ci-dessous.'
    $ui.saisie.Visibility='Visible'
    $ui.label.Content='Lien de confirmation Supabase'
    $ui.secret.MaxLength=4096
    $ui.suite.Content='Confirmer mon adresse'
    $ui.autre.Content='J''ai déjà cliqué sur le lien. Me connecter'
    $ui.autre.Visibility='Visible'
    $null=$ui.secret.Focus()
 }
 'facteur' {
    $ui.titre.Text='Ajouter le second facteur'
    $ui.aide.Text='Sur ton téléphone, ouvre Google Authenticator ou Microsoft Authenticator. Ajoute un compte avec ce QR code. Conserve ce compte dans ton application puis saisis ses 6 chiffres ci-dessous.'
    $ui.qr.Visibility='Visible'
    $ui.saisie.Visibility='Visible'
    $ui.label.Content='Code à 6 chiffres de ton application'
    $ui.secret.MaxLength=6
    $ui.suite.Content='Vérifier et activer'
    $null=$ui.secret.Focus()
 }
 'code' {
    $ui.titre.Text='Double authentification'
    $ui.aide.Text='Saisis le code actuel du compte MPP dans ton application d''authentification.'
    $ui.saisie.Visibility='Visible'
    $ui.label.Content='Code à 6 chiffres'
    $ui.secret.MaxLength=6
    $ui.suite.Content='Vérifier le code'
    $null=$ui.secret.Focus()
 }
 'valide' {
    $ui.titre.Text='Second facteur vérifié'
    $ui.aide.Text='Garde cette fenêtre ouverte pour le contrôle de ta session privée. Elle se fermera à expiration. Aucune décision sur les joueurs ne sera possible.'
    if($Mode -eq 'direction'){$ui.aide.Text='Ouverture de la console privée…'}
    $ui.suite.Content='Fermer et me déconnecter'
 }
 'interrompu' {
    $ui.titre.Text='Vérification interrompue'
    $ui.aide.Text='Le contrôle n''a pas abouti. Ferme cette fenêtre. Aucune décision sur les joueurs n''a été prise.'
    $ui.suite.Content='Fermer'
 }
 'termine' {
    $ui.titre.Text='Contrôle terminé'
    $ui.aide.Text='Ton accès administrateur est vérifié. La session a été fermée et sa réutilisation a été refusée. Le site reste en maintenance.'
    if($Mode -eq 'direction'){
       $ui.titre.Text='Session fermée'
       $ui.aide.Text='La déconnexion de la console privée a été vérifiée.'
    }elseif($Mode -eq 'controle'){
       $ui.titre.Text='Accès administrateur vérifié'
       $ui.aide.Text="✓  Double authentification validée`n✓  Fiche personnelle exclue des décisions`n✓  Session fermée et réutilisation refusée`n`nLe site reste en maintenance. Aucun droit attribué."
    }
    $ui.suite.Content='Fermer'
 }
 }
 Marquer-EtapeMpp $phase
}
function Confirmer-CompteMpp($r){
 if(!$r.access_token -or (Calculer-EmpreinteMpp $r.user.email) -cne $EmpreinteAdresse -or !$r.user.email_confirmed_at){throw 'Identité non confirmée.'}
 $script:session=$r.access_token
 $script:acteur=$r.user.id
 $profil=Appeler-ServiceMpp '/auth/v1/user' $null $script:session
 if($profil.id -cne $script:acteur -or (Calculer-EmpreinteMpp $profil.email) -cne $EmpreinteAdresse){throw 'Profil non conforme.'}
 $facteurs=@($profil.factors|Where-Object {$_.status -eq 'verified' -and $_.factor_type -eq 'totp'})
 if($facteurs.Count -gt 1 -or ($Mode -in @('connexion','controle','direction') -and $facteurs.Count -ne 1)){Retirer-SessionMpp;throw 'Facteur non conforme.'}
 if($facteurs.Count -eq 1){$script:facteur=$facteurs[0].id;Presenter-AccesMpp 'code';return}
 $enroler=Appeler-ServiceMpp '/auth/v1/factors' @{factor_type='totp';issuer='MPP';friendly_name=('Direction MPP '+(Get-Date -Format 'ddHHmmss'))} $script:session
 $script:facteur=$enroler.id
 $ui.qr.Source=Construire-ImageMpp $enroler.totp.uri
 $enroler=$null
 Presenter-AccesMpp 'facteur'
}
function Recevoir-LienMpp([string]$lien){
 $u=$null
 if(![uri]::TryCreate($lien.Trim(),[UriKind]::Absolute,[ref]$u) -or $u.GetLeftPart([UriPartial]::Path) -cne "$racine/auth/v1/verify" -or $u.UserInfo -or $u.Fragment){throw 'Lien incorrect.'}
 $champs=[Web.HttpUtility]::ParseQueryString($u.Query)
 if($champs['type'] -cnotin @('signup','email') -or $champs['token'] -cnotmatch '^[A-Za-z0-9._-]{16,512}$'){throw 'Lien incorrect.'}
 return @{type=$champs['type'];token_hash=$champs['token']}
}
function Poursuivre-AccesMpp {
 $script:probleme=''
 $ui.avis.Text=''
 $a=$ui.mail.Text.Trim().ToLowerInvariant()
 $v=$ui.secret.Password
 $ui.secret.Clear()
 if($script:phase -in @('inscription','connexion')){
   if((Calculer-EmpreinteMpp $a) -cne $EmpreinteAdresse){$ui.confirmation.Clear();$ui.avis.Text='Cette adresse ne correspond pas à celle réservée pour MPP.';return}
   if(!$v){$ui.avis.Text='Le mot de passe manque.';return}
 }
 switch($script:phase){
 'inscription' {
    $meme=$ui.confirmation.Password -ceq $v
    $ui.confirmation.Clear()
    if(!$meme -or $v.Length -lt 12){$ui.avis.Text='Saisis deux fois le même mot de passe, avec au moins 12 caractères.';return}
    if($script:dejaEnvoye){Presenter-AccesMpp 'confirmation';return}
    $script:dejaEnvoye=$true
    Marquer-EtapeMpp 'inscription_en_cours'
    $r=Appeler-ServiceMpp '/auth/v1/signup' @{email=$a;password=$v}
    $v=$null
    if($r.access_token){Confirmer-CompteMpp $r}else{Presenter-AccesMpp 'confirmation'}
 }
 'confirmation' {
    $params=Recevoir-LienMpp $v
    $v=$null
    $r=Appeler-ServiceMpp '/auth/v1/verify' $params
    $params=$null
    Confirmer-CompteMpp $r
 }
 'connexion' {
    $r=Appeler-ServiceMpp '/auth/v1/token?grant_type=password' @{email=$a;password=$v}
    $v=$null
    Confirmer-CompteMpp $r
 }
 {$_ -in @('facteur','code')} {
    if($v -cnotmatch '^[0-9]{6}$'){$ui.avis.Text='Il faut les 6 chiffres affichés sur ton téléphone.';return}
    $endpoint='/auth/v1/factors/'+$script:facteur
    $defi=Appeler-ServiceMpp ($endpoint+'/challenge') @{} $script:session
    $r=Appeler-ServiceMpp ($endpoint+'/verify') @{challenge_id=$defi.id;code=$v} $script:session
    if(!$r.access_token){throw 'Confirmation absente.'}
    $script:session=$r.access_token
    $v=$null
    $script:fin=[DateTime]::UtcNow.AddMinutes(13)
    Presenter-AccesMpp 'valide'
 }
 default {$fenetre.Close()}
 }
}
function Tester-ReponseDirectionMpp($service){
 if($null -eq $service){return $false}
 $cles=($service.PSObject.Properties.Name | Sort-Object) -join ','
 return ($cles -ceq 'decisions,etat,exclusion,maintenance' -and
    $service.etat -is [string] -and $service.etat -ceq 'prive' -and
    $service.maintenance -is [bool] -and $service.maintenance -and
    $service.exclusion -is [bool] -and $service.exclusion -and
    $service.decisions -is [bool] -and !$service.decisions)
}
function Verifier-PasserelleMpp {
 if($script:bloque -or $script:phase -ne 'valide'){return}
 if($Mode -notin @('connexion','controle','direction') -and !(Test-Path -LiteralPath $pret)){return}
 $script:bloque=$true
 $e='/functions/v1/mpp-direction-session'
 if($Mode -in @('controle','direction')){$e+='/controle'}
 $jeton=$script:session
 try{
    if($Mode -eq 'direction'){
      $e='/functions/v1/mpp-direction-session/direction'
      $chrono.Stop()
      $fenetre.IsEnabled=$false
      try {
        Ouvrir-DirectionMpp -Service {param($action) Appeler-ServiceMpp '/functions/v1/mpp-direction-session/direction' $action $script:session} -Echeance $script:fin
      } finally { $fenetre.IsEnabled=$true;[void]$fenetre.Activate() }
      $null=Appeler-ServiceMpp '/auth/v1/logout?scope=local' @{} $jeton
      $script:session=$null
      $interdit=$false
      try{$null=Appeler-ServiceMpp $e @{action='file'} $jeton}catch{$interdit=$script:probleme -in @('http_403','http_401')}
      if(!$interdit){Marquer-EtapeMpp 'revocation_a_verifier';throw 'Fermeture à contrôler.'}
      Presenter-AccesMpp 'termine'
      return
    }
    $service=Appeler-ServiceMpp $e @{} $jeton
    if($service.etat -cne 'prive' -or $service.decisions -ne $false -or $service.maintenance -ne $true){throw 'Réponse non conforme.'}
    if($Mode -in @('controle','direction')){
      if(!(Tester-ReponseDirectionMpp $service)){throw 'Contrôle de la fiche non confirmé.'}
      Marquer-EtapeMpp 'exclusion_valide'
    }else{Marquer-EtapeMpp 'passerelle_valide'}
    $null=Appeler-ServiceMpp '/auth/v1/logout?scope=local' @{} $jeton
    $script:session=$null
    $interdit=$false
    try{$null=Appeler-ServiceMpp $e @{} $jeton}catch{$interdit=$script:probleme -in @('http_403','http_401')}
    if(!$interdit){Marquer-EtapeMpp 'revocation_a_verifier';throw 'Fermeture à contrôler.'}
    Presenter-AccesMpp 'termine'
 }catch{
    if($Mode -in @('controle','direction')){
      $motif=if($script:probleme){$script:probleme}else{'reponse'}
      Presenter-AccesMpp 'interrompu'
      Marquer-EtapeMpp ('controle_'+$motif)
      Retirer-SessionMpp
      return
    }
    $ui.avis.Text=if($Mode -eq 'connexion'){'Contrôle incomplet. Ferme cette fenêtre et vérifie la fermeture de ta session avant un nouvel essai.'}else{'Le contrôle de la passerelle nécessite une vérification. Garde cette fenêtre ouverte.'}
    if($script:session){Marquer-EtapeMpp ('passerelle_'+$script:probleme)}
 }finally{$jeton=$null}
}
function Traiter-ErreurMpp {
 $code=$script:probleme
 if(!$code){$code='local'}
 Marquer-EtapeMpp ($script:phase+'_'+$code)
 $ui.avis.Text=switch($code){
  'weak_password' {$script:dejaEnvoye=$false;'Supabase demande un mot de passe plus robuste.'}
  'email_address_not_authorized' {'L''envoi à cette adresse est restreint. Reviens dans ChatGPT.'}
  'email_not_confirmed' {'Ton adresse n''est pas encore confirmée. Utilise le lien reçu par e-mail.'}
  'over_email_send_rate_limit' {'Supabase a temporairement limité l''envoi des e-mails.'}
  'invalid_credentials' {'Vérifie ton mot de passe.'}
  'otp_expired' {'Ce lien a déjà été utilisé ou a expiré. Si tu as cliqué dessus, choisis « Me connecter ».'}
  'mfa_verification_failed' {'Attends le prochain code de l''application et saisis-le.'}
  default {
   if($script:phase -in @('code','facteur')){'Code non validé. Attends un nouveau code et réessaie.'}
   elseif($script:phase -eq 'confirmation'){'Lien non validé. Copie l''adresse du bouton Supabase ou connecte-toi si tu as déjà confirmé.'}
   else{'Le contrôle n''a pas abouti. Reviens dans ChatGPT sans envoyer de données privées.'}
  }
 }
}
$ui.suite.Add_Click({
 $ui.suite.IsEnabled=$false
 try{Poursuivre-AccesMpp}catch{Traiter-ErreurMpp}finally{$ui.suite.IsEnabled=$true}
})
$ui.autre.Add_Click({
 if($Mode -in @('controle','direction')){return}
 if($script:phase -eq 'connexion'){Presenter-AccesMpp 'confirmation'}else{Presenter-AccesMpp 'connexion'}
})
$chrono=[Windows.Threading.DispatcherTimer]::new()
$chrono.Interval=[timespan]::FromSeconds(1)
$chrono.Add_Tick({
 if([DateTime]::UtcNow -gt $script:fin){$fenetre.Close();return}
 if($Mode -notin @('connexion','controle','direction') -and $script:bloque -and !(Test-Path -LiteralPath $pret)){$script:bloque=$false}
 Verifier-PasserelleMpp
})
if($Mode -eq 'essai'){
 $bon=[pscustomobject]@{etat='prive';maintenance=$true;decisions=$false;exclusion=$true}
 if(!(Tester-ReponseDirectionMpp $bon)){throw 'Contrôle local refusé.'}
 foreach($nom in @('decisions','maintenance','exclusion')){
    $mauvais=$bon.PSObject.Copy()
    $mauvais.$nom=!$bon.$nom
    if(Tester-ReponseDirectionMpp $mauvais){throw 'Réponse non conforme acceptée.'}
 }
 $bon|Add-Member -NotePropertyName inattendu -NotePropertyValue 1
 if(Tester-ReponseDirectionMpp $bon){throw 'Champ supplémentaire accepté.'}
 foreach($v in @('inscription','confirmation','facteur','code','connexion','valide','termine','interrompu')){Presenter-AccesMpp $v;if(!$ui.titre.Text){throw 'Vue non chargée.'}}
 $img=Construire-ImageMpp 'otpauth://totp/Exemple?issuer=MPP'
 if($img.PixelWidth -le 28){throw 'Image vide.'}
 $faux="$racine/auth/v1/verify?token="+('a'*32)+'&type=signup'
 $null=Recevoir-LienMpp $faux
 $refus=$false
 try{$null=Recevoir-LienMpp ($faux.Replace($racine,'https://autre.invalid'))}catch{$refus=$true}
 if(!$refus){throw 'Adresse non refusée.'}
 $compteur=@{accord=0;refus=0}
 Ouvrir-DirectionMpp -Echeance ([DateTime]::UtcNow.AddMinutes(2)) -Essai -Service {
    param($op)
    switch($op.action){
      'file'{return [pscustomobject]@{etat='file';demandes=@();dossiers=@([pscustomobject]@{dossier=[guid]::NewGuid().ToString();pseudo='Joueur_Essai';grade=9;promotion=$false})}}
      'examinerMembre'{return [pscustomobject]@{etat='apercu';pseudo='Joueur_Essai';grade=9;reference=[guid]::NewGuid().ToString();fin=[DateTimeOffset]::UtcNow.AddMinutes(1).ToUnixTimeMilliseconds()}}
      'confirmerMembre'{if($op.accord){$compteur.accord++;return [pscustomobject]@{etat='valide'}}else{$compteur.refus++;return [pscustomobject]@{etat='annule'}}}
    }
 }
 if($compteur.accord -ne 1 -or $compteur.refus -ne 1){throw 'Duplicata.'}
 Write-Output 'Console de décision, délai, annulation et double clic vérifiés.'
 Write-Output 'Vues, QR local et contrôle du lien vérifiés hors ligne.'
 $fenetre.Close()
 $http.Dispose()
 exit
}
$fenetre.Add_ContentRendered({if($Mode -in @('controle','direction')){Presenter-AccesMpp 'connexion'}else{Presenter-AccesMpp $Mode};$null=$fenetre.Activate();$chrono.Start()})
$fenetre.Add_Closed({
 $chrono.Stop()
 if($script:phase -notin @('termine','interrompu')){Marquer-EtapeMpp ('ferme_'+$script:phase)}
 Retirer-SessionMpp
 $ui.qr.Source=$null
 $ui.secret.Clear()
 $ui.confirmation.Clear()
 $ui.mail.Clear()
 $http.Dispose()
})
try{$null=$fenetre.ShowDialog()}catch{Marquer-EtapeMpp 'echec_fenetre';Retirer-SessionMpp;exit 1}
