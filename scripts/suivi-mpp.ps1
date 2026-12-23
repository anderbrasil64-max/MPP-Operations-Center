# Vue locale en lecture seule. La progression vient des résultats constatés.
param([Parameter(Mandatory=$true)][string]$Fichier)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
$source = (Resolve-Path -LiteralPath $Fichier).Path
$recu = [IO.Path]::ChangeExtension($source, 'vu.txt')
[xml]$modele = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        Title="MPP   ·   Suivi en direct" Width="462" Height="666" MinHeight="460" MinWidth="420"
        Background="#071D38" Foreground="White" FontFamily="Segoe UI" WindowStartupLocation="CenterScreen">
  <ScrollViewer VerticalScrollBarVisibility="Auto">
    <StackPanel Margin="28,22,28,18">
      <DockPanel>
        <TextBlock Name="Maj" DockPanel.Dock="Right" FontSize="12" Foreground="#A1C7F8" VerticalAlignment="Center"/>
        <TextBlock Name="Etape" FontWeight="SemiBold" FontSize="14" Foreground="#85D2FF" />
      </DockPanel>
      <Grid Width="106" Height="106" Margin="0,16,0,9">
        <Ellipse Stroke="#21446B" StrokeThickness="5" Margin="4"/>
        <Ellipse Name="Tour" Stroke="#74D3FF" StrokeThickness="5" StrokeDashArray="9 90" StrokeDashCap="Round" Margin="4" RenderTransformOrigin=".5,.5">
          <Ellipse.RenderTransform><RotateTransform Angle="0"/></Ellipse.RenderTransform>
        </Ellipse>
        <TextBlock Name="Pourcent" FontSize="26" FontWeight="SemiBold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
      </Grid>
      <ProgressBar Name="Avancement" AutomationProperties.Name="Progression de l’étape" Height="6" Margin="0,3,0,12" Foreground="#73CEFE" Background="#263F60" BorderThickness="0"/>
      <TextBlock Name="Statut" FontSize="19" FontWeight="SemiBold" TextAlignment="Center" TextWrapping="Wrap"/>
      <TextBlock Name="Texte" Foreground="#D2E5FF" FontSize="13" TextAlignment="Center" TextWrapping="Wrap" MinHeight="37" Margin="0,6,0,10"/>
      <Border Background="#112E4F" CornerRadius="7" Padding="14,10">
        <StackPanel Name="Liste"/>
      </Border>
      <DockPanel Margin="0,18,0,8">
        <TextBlock Name="Total" DockPanel.Dock="Right" FontSize="14" FontWeight="SemiBold"/>
        <TextBlock Text="Préparation de l’ouverture du site" FontSize="13"/>
      </DockPanel>
      <ProgressBar Name="Global" AutomationProperties.Name="Progression globale" Height="5" Minimum="0" Maximum="100" Foreground="#7CDEB8" Background="#365578" BorderThickness="0"/>
      <TextBlock Name="Pied" Foreground="#ADCAEA" Margin="0,11,0,0" FontSize="12" TextAlignment="Center" TextWrapping="Wrap"/>
    </StackPanel>
  </ScrollViewer>
</Window>
'@
$fenetre = [Windows.Markup.XamlReader]::Load([Xml.XmlNodeReader]::new($modele))
$tour = $fenetre.FindName('Tour')
$rotation = [Windows.Media.Animation.DoubleAnimation]::new(0.0,360.0,[Windows.Duration]::new([timespan]::FromSeconds(1.7)))
$rotation.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
$animation = [Windows.Media.RotateTransform]::AngleProperty
$script:dernier = ''
function Actualiser-SuiviMpp {
    try {
        $brut = [IO.File]::ReadAllText($source)
        if ($brut -ceq $script:dernier) { return }
        $s = $brut | ConvertFrom-Json
        $n = @($s.items).Count
        if ($n -lt 1 -or $n -gt 20) {return}
        $ok = @(1..$n | Where-Object { $s.completed -contains $_ })
        $taux = [math]::Floor(100*$ok.Count/$n)
        $fenetre.FindName('Pourcent').Text = "$taux %"
        $fenetre.FindName('Avancement').Maximum = $n
        $fenetre.FindName('Avancement').Value = $ok.Count
        $fenetre.FindName('Avancement').Foreground = if($ok.Count -eq $n){'#7CDEB8'}elseif($s.mode -eq 'paused'){'#FFD283'}else{'#73CEFE'}
        $fenetre.FindName('Etape').Text = "MPP   /   ÉTAPE $($s.step) SUR $($s.total)"
        $fenetre.FindName('Maj').Text = "Mis à jour à $($s.stamp)"
        $fenetre.FindName('Statut').Text = $s.status
        $fenetre.FindName('Texte').Text = $s.detail
        $fenetre.FindName('Total').Text = "$($s.global) %"
        $fenetre.FindName('Global').Value = $s.global
        $fenetre.FindName('Pied').Text = if ($ok.Count -eq $n) { "$n contrôles validés   ·   Tu peux fermer cette fenêtre." } else { "$($ok.Count) sur $n validés   ·   Fermer ce suivi ne coupe pas les essais." }
        $liste = $fenetre.FindName('Liste')
        $liste.Children.Clear()
        for ($i=1; $i -le $n; $i++) {
            $l = [Windows.Controls.TextBlock]::new()
            $l.FontSize=13
            $l.Margin = '0,4,0,4'
            $l.TextWrapping = 'Wrap'
            $signe = '○'
            $l.Foreground = '#BED3EE'
            if ($ok -contains $i) { $signe = '✓'; $l.Foreground = '#8BE5C6' }
            elseif ($i -eq $s.active) {
                $signe = '›'; $l.FontWeight='SemiBold'; $l.Foreground=if($s.mode -eq 'paused'){'#FFD283'}else{'#93D8FF'}
            }
            $l.Text = "$signe    $($s.items[$i-1])"
            $null = $liste.Children.Add($l)
        }
        $tour.RenderTransform.BeginAnimation($animation, $null)
        $tour.StrokeDashArray = '9 90'
        $tour.Stroke = '#74D3FF'
        if ($s.mode -eq 'running' -and [Windows.SystemParameters]::ClientAreaAnimation) {
            $tour.RenderTransform.BeginAnimation($animation, $rotation)
        } elseif ($s.mode -eq 'paused') { $tour.Stroke='#FFD283' }
        elseif ($taux -eq 100) {$tour.Stroke='#8BE5C6';$tour.StrokeDashArray='100 1'}
        $script:dernier = $brut
        [IO.File]::WriteAllText($recu,"$($s.stamp) $taux % / $($s.mode) / $($fenetre.IsVisible)")
    } catch { $fenetre.FindName('Maj').Text = 'Synchronisation…' }
}
$minuteur = [Windows.Threading.DispatcherTimer]::new()
$minuteur.Interval = [timespan]::FromMilliseconds(600)
$minuteur.Add_Tick({Actualiser-SuiviMpp})
$fenetre.Add_ContentRendered({Actualiser-SuiviMpp; $minuteur.Start()})
$fenetre.Add_Closed({$minuteur.Stop()})
$null = $fenetre.ShowDialog()
