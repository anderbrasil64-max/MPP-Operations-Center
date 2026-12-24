# Console du titulaire, ouverte après validation du second facteur.
function Ouvrir-DirectionMpp([scriptblock]$Service,[datetime]$Echeance,[switch]$Essai){
 [xml]$markup=@'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="MPP   ·   Administration privée"
 WindowStartupLocation="CenterScreen" Width="560" MinWidth="460" MinHeight="395" SizeToContent="Height"
 Background="#F4F7FC" Foreground="#122D48" FontFamily="Segoe UI" FontSize="15">
 <Window.Resources>
  <Style TargetType="Button"><Setter Property="Padding" Value="12,10"/><Setter Property="Margin" Value="0,6"/>
   <Setter Property="Background" Value="White"/><Setter Property="BorderBrush" Value="#115791"/>
   <Setter Property="Foreground" Value="#164E7C"/><Setter Property="FontWeight" Value="SemiBold"/></Style>
 </Window.Resources>
 <ScrollViewer VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Disabled">
  <StackPanel Margin="28,25">
   <TextBlock Text="MPP    /    ADMINISTRATION PRIVÉE" Foreground="#1461A6" FontWeight="SemiBold" FontSize="12"/>
   <TextBlock Text="Validation des membres" FontSize="26" FontWeight="SemiBold" Margin="0,17,0,6"/>
   <TextBlock Text="Tu peux valider toutes les demandes, y compris ta fiche joueur. Le grade vient de Wargaming. Pour le commandant, la connexion doit dater de moins de cinq minutes." TextWrapping="Wrap" Foreground="#405676"/>
   <Border BorderBrush="#CBD9EA" BorderThickness="1" CornerRadius="7" Background="White" Padding="16" Margin="0,14,0,8">
    <StackPanel>
     <TextBlock Name="candidat" Text="Dossier du clan" FontSize="20" FontWeight="SemiBold"/>
     <TextBlock Name="statut" TextWrapping="Wrap" Margin="0,6,0,0" AutomationProperties.LiveSetting="Polite"/>
     <ProgressBar Name="temps" Maximum="120000" Height="5" Margin="0,12,0,0" Foreground="#1972BB" Visibility="Collapsed"/>
    </StackPanel>
   </Border>
   <ComboBox Name="membres" DisplayMemberPath="libelle" Padding="8" Visibility="Collapsed" />
   <Button Name="examiner" Content="Examiner la demande sélectionnée" IsEnabled="False"/>
   <Button Name="confirmer" Visibility="Collapsed" IsEnabled="False" IsDefault="False" Foreground="White" Background="#115791"/>
   <Button Name="annuler" Visibility="Collapsed" Content="Annuler"/>
   <StackPanel Name="discord" Margin="0,12,0,0">
    <TextBlock Text="Liaisons Discord" FontSize="20" FontWeight="SemiBold"/>
    <TextBlock Name="info" TextWrapping="Wrap" Margin="0,5,0,8"/>
    <ComboBox Name="liste" DisplayMemberPath="libelle" Padding="8" Visibility="Collapsed"/>
    <UniformGrid Columns="2" Name="choix" Visibility="Collapsed">
     <Button Name="lier" Content="Valider la liaison" Margin="0,7,5,7"/>
     <Button Name="refuser" Content="Refuser la liaison" Margin="5,7,0,7"/>
    </UniformGrid>
    <Button Name="actualiser" Content="Actualiser les demandes"/>
   </StackPanel>
   <Button Name="quitter" Content="Fermer et me déconnecter" Margin="0,18,0,0"/>
  </StackPanel>
 </ScrollViewer>
</Window>
'@
 $vueDirection=[Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($markup))
 $vueDirection.MaxHeight=[Math]::Max(395,[Windows.SystemParameters]::WorkArea.Height-45)
 $panneau=@{}
 foreach($nom in 'membres','candidat','statut','temps','examiner','confirmer','annuler','discord','liste','info','choix','lier','refuser','actualiser','quitter'){
  $panneau[$nom]=$vueDirection.FindName($nom)
  if(!$panneau[$nom]){throw 'Console incomplète.'}
 }
 $grades=@('','Commandant','Commandant en second','Officier du personnel','Officier de combat','Officier du renseignement','Quartier-maître','Recruteur','Officier subalterne','Soldat','Recrue','Réserviste')
 $courant=@{dossier=$null;occupe=$false;valide=$false}
 $minuteur=[Windows.Threading.DispatcherTimer]::new()
 $minuteur.Interval=[timespan]::FromMilliseconds(250)
 function Reset-DossierMpp([string]$message){
  $courant.dossier=$null
  $panneau.confirmer.IsEnabled=$false
  foreach($n in 'confirmer','annuler','temps'){$panneau[$n].Visibility='Collapsed'}
  $panneau.candidat.Text='Dossier du clan'
  $panneau.statut.Text=$message
  $panneau.examiner.Visibility='Visible'
  if($panneau.membres.Items.Count){$panneau.membres.Visibility='Visible'}
  $panneau.discord.Visibility='Visible'
 }
 function Lire-FileDirectionMpp {
  $panneau.membres.Items.Clear()
  $panneau.membres.Visibility='Collapsed'
  $panneau.examiner.IsEnabled=$false
  $panneau.liste.Items.Clear()
  $panneau.choix.Visibility='Collapsed'
  $panneau.liste.Visibility='Collapsed'
  $r=& $Service @{action='file'}
  if($r.etat -eq 'maintenance'){
   $panneau.examiner.IsEnabled=$false
   $panneau.info.Text='Les demandes seront disponibles à l''ouverture.'
   Reset-DossierMpp 'Accès administrateur vérifié. La maintenance bloque toute décision.'
   return
  }
  if($r.etat -cne 'file'){throw 'Lecture indisponible.'}
  foreach($d in @($r.dossiers)){
   if($d.dossier -cnotmatch '^[a-f0-9-]{36}$' -or $d.pseudo -cnotmatch '^[a-zA-Z0-9_]{3,24}$' -or $d.grade -notin (1..11)){throw 'Demande incorrecte.'}
   $nature=if($d.promotion){'Promotion'}else{'Inscription'}
   $null=$panneau.membres.Items.Add([pscustomobject]@{libelle=($d.pseudo+'   ·   '+$grades[[int]$d.grade]+'   ·   '+$nature);dossier=$d.dossier;pseudo=$d.pseudo;grade=$d.grade})
  }
  if($panneau.membres.Items.Count){
   $panneau.membres.Visibility='Visible'
   $panneau.membres.SelectedIndex=0
   $panneau.examiner.IsEnabled=$true
   $panneau.statut.Text='Sélectionne le membre, puis vérifie son grade avant de confirmer.'
  }else{$panneau.statut.Text='Aucune demande à examiner. Pour une candidature de commandant, une connexion récente est nécessaire.'}
  foreach($d in @($r.demandes)){
   if($d.demande -cnotmatch '^[a-f0-9-]{36}$' -or $d.pseudo -cnotmatch '^[a-zA-Z0-9_]{3,24}$'){throw 'Dossier incorrect.'}
   $nomDiscord=([string]$d.nom) -replace '[\p{C}\r\n]',''
   $null=$panneau.liste.Items.Add([pscustomobject]@{libelle=($d.pseudo+'   ·   '+$nomDiscord);demande=$d.demande})
  }
  $panneau.info.Text='Aucune demande de liaison en attente.'
  if($panneau.liste.Items.Count){
   $panneau.info.Text='Sélectionne la demande à examiner.'
   $panneau.liste.Visibility='Visible'
   $panneau.choix.Visibility='Visible'
   $panneau.liste.SelectedIndex=0
  }
 }
 function Actualiser-DelaiDirectionMpp {
  if([datetime]::UtcNow -ge $Echeance){$vueDirection.Close();return}
  if(!$courant.dossier){return}
  $reste=[long]$courant.dossier.fin-[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if($reste -le 0){Reset-DossierMpp 'Délai expiré. Examine de nouveau le dossier.';return}
  $panneau.temps.Value=[Math]::Min(120000L,$reste)
  $panneau.statut.Text=('Grade Wargaming vérifié · '+$grades[[int]$courant.dossier.grade]+'. Accord valable encore ')+[timespan]::FromSeconds([Math]::Ceiling($reste/1000)).ToString('mm\:ss')+'.'
 }
 function Traiter-ChoixMpp([string]$choix){
  if($courant.occupe -or [datetime]::UtcNow -ge $Echeance){return}
  $courant.occupe=$true
  try {
   if($choix -eq 'examiner' -and !$courant.dossier){
    $ligne=$panneau.membres.SelectedItem
    if(!$ligne){return}
    $r=& $Service @{action='examinerMembre';dossier=$ligne.dossier}
    if($r.etat -eq 'aucun'){Reset-DossierMpp 'Cette demande a changé. Actualise la liste ou demande une nouvelle connexion.';return}
    if($r.etat -cne 'apercu' -or $r.pseudo -cne $ligne.pseudo -or $r.grade -ne $ligne.grade -or $r.pseudo -cnotmatch '^[a-zA-Z0-9_]{3,24}$' -or $r.reference -cnotmatch '^[a-f0-9-]{36}$' -or
       $r.fin -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+121000){throw 'Dossier indisponible.'}
    $courant.dossier=$r
    $panneau.membres.Visibility='Collapsed'
    $panneau.candidat.Text=$r.pseudo
    $panneau.examiner.Visibility='Collapsed'
    $panneau.discord.Visibility='Collapsed'
    $panneau.confirmer.Content='Valider '+$r.pseudo+' · '+$grades[[int]$r.grade]
    $panneau.confirmer.IsEnabled=$true
    foreach($n in 'confirmer','annuler','temps'){$panneau[$n].Visibility='Visible'}
    [void]$panneau.annuler.Focus()
    Actualiser-DelaiDirectionMpp
   } elseif($choix -in 'confirmer','annuler'){
    Actualiser-DelaiDirectionMpp
    if(!$courant.dossier -or !$panneau.confirmer.IsEnabled){return}
    $d=$courant.dossier
    Reset-DossierMpp 'Décision en cours de vérification…'
    $r=& $Service @{action='confirmerMembre';reference=$d.reference;accord=($choix -eq 'confirmer')}
    if($r.etat -ceq 'valide' -and $choix -eq 'confirmer'){
     $courant.valide=$true
     Lire-FileDirectionMpp
     $panneau.candidat.Text=$d.pseudo
     $panneau.statut.Text='Validation enregistrée. Le membre doit se reconnecter pour accéder au site.'
    }elseif($r.etat -ceq 'annule'){Reset-DossierMpp 'Décision annulée. Aucun droit accordé.'}
    elseif($r.etat -ceq 'conflit'){Reset-DossierMpp 'Dossier déjà traité ou modifié. Vérifie la situation avant de poursuivre.'}
    else{throw 'Réponse non confirmée.'}
   } elseif(!$courant.dossier -and $choix -eq 'actualiser'){Lire-FileDirectionMpp}
   elseif(!$courant.dossier -and $choix -in 'lier','refuser'){
    $ligne=$panneau.liste.SelectedItem
    if(!$ligne){return}
    $verbe=if($choix -eq 'lier'){'Valider'}else{'Refuser'}
    $accord=[Windows.MessageBox]::Show($vueDirection,($verbe+' la liaison Discord de '+$ligne.libelle+' ?'),'MPP · Décision privée','YesNo','Question','No')
    if($accord -ne 'Yes' -or [datetime]::UtcNow -ge $Echeance){return}
    $r=& $Service @{action='decider';demande=$ligne.demande;accord=($choix -eq 'lier')}
    if($r.etat -cne 'ok'){throw 'Décision non confirmée.'}
    Lire-FileDirectionMpp
   }
  } catch { Reset-DossierMpp 'Résultat non confirmé. Actualise les demandes avant toute autre action.' }
  finally { $courant.occupe=$false }
 }
 foreach($n in 'examiner','confirmer','annuler','actualiser','lier','refuser'){
   $panneau[$n].Add_Click({param($source,$argument) Traiter-ChoixMpp $source.Name})
 }
 $panneau.quitter.Add_Click({$vueDirection.Close()})
 $minuteur.Add_Tick({Actualiser-DelaiDirectionMpp})
 Reset-DossierMpp 'Examine le dossier avant de prendre une décision. Aucun accès ne sera accordé automatiquement.'
 Lire-FileDirectionMpp
 try {
  if($Essai){
    function Clic-DirectionMpp($n){$panneau[$n].RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))}
    Clic-DirectionMpp 'confirmer'
    Clic-DirectionMpp 'examiner'
    if(!$courant.dossier -or $panneau.confirmer.IsDefault -or !$panneau.confirmer.IsEnabled){throw 'Aperçu absent.'}
    Clic-DirectionMpp 'annuler'
    if($courant.dossier -or !$panneau.statut.Text.StartsWith('Décision annulée')){throw 'Annulation absente.'}
    Clic-DirectionMpp 'examiner'
    $courant.dossier.fin=1
    Clic-DirectionMpp 'confirmer'
    if($courant.dossier -or !$panneau.statut.Text.StartsWith('Délai expiré')){throw 'Délai ignoré.'}
    Clic-DirectionMpp 'examiner'
    Clic-DirectionMpp 'confirmer'
    Clic-DirectionMpp 'confirmer'
    if(!$courant.valide -or $panneau.confirmer.IsEnabled){throw 'Nomination incorrecte.'}
    $vueDirection.Close()
  } else {
    $minuteur.Start()
    [void]$vueDirection.ShowDialog()
  }
 } finally {$minuteur.Stop();$courant.dossier=$null;$panneau.liste.Items.Clear()}
}
