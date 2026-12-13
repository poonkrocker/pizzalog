<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Database;
use Pizzalog\Core\Request;
use Pizzalog\Core\Response;

class SeasonalPizzaController
{
    public static function ensureTables(?\PDO $pdo = null): void
    {
        $pdo ??= Database::pdo();
        RecipeCostingController::ensureTables($pdo);
        $pdo->exec("
            CREATE TABLE IF NOT EXISTS seasonal_pizza_variant_periods (
              id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
              business_id BIGINT UNSIGNED NOT NULL,
              variant_id BIGINT UNSIGNED NOT NULL,
              start_date DATE NOT NULL,
              end_date DATE DEFAULT NULL,
              source ENUM('manual','inferred') NOT NULL DEFAULT 'manual',
              verified TINYINT(1) NOT NULL DEFAULT 0,
              notes VARCHAR(500) DEFAULT NULL,
              created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
              PRIMARY KEY (id),
              KEY idx_seasonal_period_variant (business_id,variant_id,start_date,end_date)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        ");
        $pdo->exec("
            CREATE TABLE IF NOT EXISTS seasonal_pizza_variant_recipes (
              business_id BIGINT UNSIGNED NOT NULL,
              variant_id BIGINT UNSIGNED NOT NULL,
              recipe_id BIGINT UNSIGNED NOT NULL,
              created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (business_id,variant_id),
              UNIQUE KEY uq_seasonal_variant_recipe (business_id,recipe_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        ");
    }

    public function index(Request $req): void
    {
        $bid=(int)$req->auth['business_id'];
        $from=trim((string)($req->query['from']??'2022-09-01'));
        $to=trim((string)($req->query['to']??date('Y-m-d')));
        if(!preg_match('/^\d{4}-\d{2}-\d{2}$/',$from)||!preg_match('/^\d{4}-\d{2}-\d{2}$/',$to)||$from>$to){
            Response::error('Rango de fechas inválido.',422); return;
        }
        $pdo=Database::pdo();
        self::ensureTables($pdo);
        $p=$pdo->prepare("SELECT id FROM products WHERE business_id=? AND name='Pizza de la semana' LIMIT 1");
        $p->execute([$bid]); $parentId=(int)($p->fetchColumn()?:0);
        if(!$parentId){Response::ok(['parent_product_id'=>null,'from'=>$from,'to'=>$to,'variants'=>[],'recipes'=>[]]);return;}

        $sql="SELECT pv.id AS variant_id,pv.label,pv.price,pv.is_active,
                     COALESCE(sa.units,0) AS units,COALESCE(sa.revenue,0) AS revenue,
                     COALESCE(sa.tickets,0) AS tickets,COALESCE(sa.sale_days,0) AS sale_days,
                     sa.first_sale,sa.last_sale,
                     CASE WHEN sa.first_sale IS NOT NULL AND sa.last_sale IS NOT NULL
                          THEN DATEDIFF(sa.last_sale,sa.first_sale)+1 ELSE 0 END AS span_days,
                     CASE WHEN COALESCE(sa.sale_days,0)>0 THEN sa.units/sa.sale_days ELSE NULL END AS units_per_sale_day,
                     COALESCE(sa.midday_units,0) AS midday_units,
                     COALESCE(sa.night_units,0) AS night_units,
                     COALESCE(sa.local_units,0) AS local_units,
                     COALESCE(sa.delivery_units,0) AS delivery_units,
                     COALESCE(pd.verified_days,0) AS verified_days,
                     CASE WHEN pd.verified_days>0 THEN sa.units/pd.verified_days ELSE NULL END AS units_per_available_day,
                     svr.recipe_id,rs.name AS recipe_name
                FROM product_variants pv
           LEFT JOIN (
                 SELECT si.variant_id,SUM(si.quantity) AS units,SUM(si.line_total) AS revenue,
                        COUNT(DISTINCT si.sale_id) AS tickets,
                        COUNT(DISTINCT DATE(s.created_at)) AS sale_days,
                        MIN(DATE(s.created_at)) AS first_sale,
                        MAX(DATE(s.created_at)) AS last_sale,
                        SUM(CASE WHEN HOUR(s.created_at)>=11 AND HOUR(s.created_at)<16 THEN si.quantity ELSE 0 END) AS midday_units,
                        SUM(CASE WHEN HOUR(s.created_at)>=19 OR HOUR(s.created_at)<3 THEN si.quantity ELSE 0 END) AS night_units,
                        SUM(CASE WHEN s.channel IN ('counter','takeaway','dine_in') THEN si.quantity ELSE 0 END) AS local_units,
                        SUM(CASE WHEN s.channel NOT IN ('counter','takeaway','dine_in') THEN si.quantity ELSE 0 END) AS delivery_units
                   FROM sale_items si JOIN sales s ON s.id=si.sale_id
                  WHERE s.business_id=? AND s.status='completed' AND s.created_at>=?
                    AND s.created_at<DATE_ADD(?,INTERVAL 1 DAY)
                    AND si.parent_sale_item_id IS NULL AND si.variant_id IS NOT NULL
                  GROUP BY si.variant_id
             ) sa ON sa.variant_id=pv.id
           LEFT JOIN (
                 SELECT business_id,variant_id,
                        SUM(DATEDIFF(LEAST(COALESCE(end_date,CURRENT_DATE()),?),GREATEST(start_date,?))+1) AS verified_days
                   FROM seasonal_pizza_variant_periods
                  WHERE business_id=? AND verified=1 AND start_date<=?
                    AND (end_date IS NULL OR end_date>=?)
                  GROUP BY business_id,variant_id
             ) pd ON pd.business_id=pv.business_id AND pd.variant_id=pv.id
           LEFT JOIN seasonal_pizza_variant_recipes svr
                  ON svr.business_id=pv.business_id AND svr.variant_id=pv.id
           LEFT JOIN recipe_studio_recipes rs
                  ON rs.id=svr.recipe_id AND rs.business_id=svr.business_id AND rs.is_active=1
               WHERE pv.business_id=? AND pv.product_id=?
               ORDER BY units DESC,revenue DESC,pv.label";
        $q=$pdo->prepare($sql);$q->execute([$bid,$from,$to,$to,$from,$bid,$to,$from,$bid,$parentId]);
        $variants=array_map(static fn(array $r):array=>[
            'variant_id'=>(int)$r['variant_id'],'label'=>(string)$r['label'],
            'price'=>(float)$r['price'],'is_active'=>(int)$r['is_active'],
            'units'=>(float)$r['units'],'revenue'=>(float)$r['revenue'],'tickets'=>(int)$r['tickets'],
            'sale_days'=>(int)$r['sale_days'],'span_days'=>(int)$r['span_days'],
            'units_per_sale_day'=>$r['units_per_sale_day']!==null?(float)$r['units_per_sale_day']:null,
            'midday_units'=>(float)$r['midday_units'],'night_units'=>(float)$r['night_units'],
            'local_units'=>(float)$r['local_units'],'delivery_units'=>(float)$r['delivery_units'],
            'first_sale'=>$r['first_sale'],'last_sale'=>$r['last_sale'],
            'verified_days'=>(int)$r['verified_days'],
            'units_per_available_day'=>$r['units_per_available_day']!==null?(float)$r['units_per_available_day']:null,
            'recipe_id'=>$r['recipe_id']!==null?(int)$r['recipe_id']:null,'recipe_name'=>$r['recipe_name'],
        ],$q->fetchAll(\PDO::FETCH_ASSOC));

        $rq=$pdo->prepare("SELECT id,name,recipe_type,linked_product_id,yield_quantity,yield_unit,price
            FROM recipe_studio_recipes WHERE business_id=? AND is_active=1 AND recipe_type='product' AND linked_product_id IS NULL ORDER BY name");
        $rq->execute([$bid]);
        $recipes=array_map(static fn(array $r):array=>[
            'id'=>(int)$r['id'],'name'=>(string)$r['name'],
            'linked_product_id'=>$r['linked_product_id']!==null?(int)$r['linked_product_id']:null,
            'yield_quantity'=>(float)$r['yield_quantity'],'yield_unit'=>(string)$r['yield_unit'],
            'price'=>(float)$r['price'],
        ],$rq->fetchAll(\PDO::FETCH_ASSOC));
        Response::ok(['parent_product_id'=>$parentId,'from'=>$from,'to'=>$to,'variants'=>$variants,'recipes'=>$recipes]);
    }

    /**
     * Exporta las pizzas de la semana cargadas en el Laboratorio como JSON
     * (misma estructura que pizzas_semana_<anio>_<slug>.json). Semanas Jueves a Domingo.
     * GET /analytics/seasonal-pizzas/export?year=2026&cutoff=YYYY-MM-DD
     */
    public function export(Request $req): void
    {
        $bid=(int)$req->auth['business_id'];
        $year=(int)($req->query['year']??date('Y'));
        if($year<2000||$year>2100){Response::error('Año inválido.',422);return;}
        $cutoff=trim((string)($req->query['cutoff']??($year<(int)date('Y')?"$year-12-31":date('Y-m-d'))));
        if(!preg_match('/^\d{4}-\d{2}-\d{2}$/',$cutoff)){Response::error('Fecha de corte inválida.',422);return;}
        $pdo=Database::pdo();
        self::ensureTables($pdo);

        $b=$pdo->prepare("SELECT name FROM businesses WHERE id=?");
        $b->execute([$bid]); $bizName=(string)($b->fetchColumn()?:'');
        $p=$pdo->prepare("SELECT id FROM products WHERE business_id=? AND name='Pizza de la semana' LIMIT 1");
        $p->execute([$bid]); $parentId=(int)($p->fetchColumn()?:0);

        $tz=new \DateTimeZone('America/Argentina/Cordoba');
        $d=static fn(string $x):\DateTimeImmutable=>new \DateTimeImmutable($x,$tz);
        // Semana 1 = primer jueves del año (el JSON de referencia arranca el 01/01/2026, jueves).
        $first=$d("$year-01-01");
        $first=$first->modify('+'.((4-(int)$first->format('N')+7)%7).' days');
        $weekOf=static function(\DateTimeImmutable $day) use ($first):int{
            return (int)floor(($day->getTimestamp()-$first->getTimestamp())/604800)+1;
        };
        $weekStart=static fn(int $n):\DateTimeImmutable=>$first->modify('+'.(($n-1)*7).' days');

        $rows=[];
        if($parentId){
            $sql="SELECT pv.id AS variant_id,pv.label,pv.price,pv.is_active,svr.recipe_id,
                         rs.name AS recipe_name,rs.price AS recipe_price
                    FROM product_variants pv
               LEFT JOIN seasonal_pizza_variant_recipes svr ON svr.business_id=pv.business_id AND svr.variant_id=pv.id
               LEFT JOIN recipe_studio_recipes rs ON rs.id=svr.recipe_id AND rs.business_id=svr.business_id
                   WHERE pv.business_id=? AND pv.product_id=?";
            $q=$pdo->prepare($sql);$q->execute([$bid,$parentId]);$rows=$q->fetchAll(\PDO::FETCH_ASSOC);
        }
        $ingQ=$pdo->prepare("SELECT COALESCE(s.name,r2.name) AS name
                FROM recipe_studio_components c
           LEFT JOIN supplies s ON s.id=c.supply_id
           LEFT JOIN recipe_studio_recipes r2 ON r2.id=c.component_recipe_id
               WHERE c.business_id=? AND c.recipe_id=? ORDER BY c.sort_order,c.id");
        $perQ=$pdo->prepare("SELECT start_date,end_date,verified,notes FROM seasonal_pizza_variant_periods
               WHERE business_id=? AND variant_id=? ORDER BY start_date");
        $cut=$d($cutoff);
        $pizzas=[];
        foreach($rows as $r){
            $perQ->execute([$bid,(int)$r['variant_id']]);
            $periods=$perQ->fetchAll(\PDO::FETCH_ASSOC);
            $ings=[];
            if($r['recipe_id']){
                $ingQ->execute([$bid,(int)$r['recipe_id']]);
                $ings=array_values(array_filter(array_map('trim',$ingQ->fetchAll(\PDO::FETCH_COLUMN)),'strlen'));
            }
            $name=(string)$r['label'];
            $price=(float)$r['price']>0?(float)$r['price']:((float)($r['recipe_price']??0)>0?(float)$r['recipe_price']:null);
            if($price!==null&&floor($price)==$price)$price=(int)$price;
            $desc=count($ings)?ucfirst(mb_strtolower(implode(', ',array_slice($ings,0,-1)))).(count($ings)>1?' y ':'').mb_strtolower(end($ings)).'.':null;
            if(count($ings)===1)$desc=$ings[0].'.';
            // Una entrada por semana (Jue–Dom) en que estuvo disponible, como en el archivo de referencia.
            $weeks=[];
            foreach($periods as $per){
                $s=$d($per['start_date']);$e=$per['end_date']?$d($per['end_date']):$cut;
                if($e>$cut)$e=$cut;
                if((int)$e->format('Y')<$year||(int)$s->format('Y')>$year)continue;
                for($n=max(1,$weekOf($s));$n<=$weekOf($e)&&$n<=60;$n++){
                    $ws=$weekStart($n);$we=$ws->modify('+3 days');
                    if($we<$s||$ws>$e||(int)$ws->format('Y')!==$year)continue;
                    $weeks[$n]=['ws'=>$ws,'we'=>$we,'note'=>$per['notes']];
                }
            }
            foreach($weeks as $n=>$w){
                $pizzas[]=[
                    'semana_inicio'=>$w['ws']->format('Y-m-d'),
                    'semana_fin'=>$w['we']->format('Y-m-d'),
                    'nombre'=>$name,
                    'ingredientes'=>$ings,
                    'descripcion'=>$desc,
                    'precio'=>$price,
                    'fuentes'=>['web_db'],
                    'fecha_maps'=>null,
                    'fecha_web_art'=>null,
                    'db_id'=>(int)$r['variant_id'],
                    'image_url'=>null,
                    'notas'=>$w['note']?:null,
                    'numero_semana_jue_dom_2026'=>$n,
                ];
            }
        }
        usort($pizzas,static fn($a,$b)=>[$a['semana_inicio'],$a['nombre']]<=>[$b['semana_inicio'],$b['nombre']]);

        // Semanas transcurridas sin pizza cargada y semanas restantes del año.
        $done=array_flip(array_column($pizzas,'numero_semana_jue_dom_2026'));
        $lastWeek=min($weekOf($cut),60);
        $fmt=static fn(\DateTimeImmutable $a,\DateTimeImmutable $b):string=>
            ['','Lun','Mar','Mié','Jue','Vie','Sáb','Dom'][(int)$a->format('N')].' '.$a->format('d/m').' al '
            .['','Lun','Mar','Mié','Jue','Vie','Sáb','Dom'][(int)$b->format('N')].' '.$b->format('d/m/Y');
        $missing=[];$rest=[];
        for($n=1;$n<=60;$n++){
            $ws=$weekStart($n);if((int)$ws->format('Y')!==$year)break;
            $we=$ws->modify('+3 days');
            $item=['numero_semana_jue_dom_2026'=>$n,'semana_inicio'=>$ws->format('Y-m-d'),
                   'semana_fin'=>$we->format('Y-m-d'),'rango_legible'=>$fmt($ws,$we)];
            if($ws<=$cut){ if(!isset($done[$n])) $missing[]=$item+['motivo_conocido'=>null]; }
            else $rest[]=$item;
        }
        Response::ok([
            'pizzeria'=>$bizName,
            'anio'=>$year,
            'criterio_semana'=>'Jueves a Domingo',
            'zona_horaria'=>'America/Argentina/Cordoba (UTC-3)',
            'fecha_corte'=>$cutoff,
            'resumen'=>[
                'total_semanas_transcurridas_2026'=>max(0,count($missing)+count($done)),
                'total_pizzas_registradas'=>count($pizzas),
                'total_semanas_faltantes_a_la_fecha'=>count($missing),
                'semanas_operativas_faltantes'=>count($missing),
                'semanas_restantes_anio'=>count($rest),
            ],
            'semanas_faltantes'=>$missing,
            'semanas_restantes_2026'=>$rest,
            'pizzas_de_la_semana'=>$pizzas,
        ]);
    }

    public function linkRecipe(Request $req): void
    {
        $bid=(int)$req->auth['business_id'];$variantId=(int)$req->param('variant_id');
        $recipeId=(int)$req->input('recipe_id',0);
        $components=$req->input('components');
        $pdo=Database::pdo();
        self::ensureTables($pdo);

        if($variantId>0){
            $v=$pdo->prepare("SELECT pv.id,pv.label,pv.price FROM product_variants pv JOIN products p
                ON p.id=pv.product_id AND p.business_id=pv.business_id
                WHERE pv.id=? AND pv.business_id=? AND p.name='Pizza de la semana' LIMIT 1");
            $v->execute([$variantId,$bid]);
            $variantRow=$v->fetch(\PDO::FETCH_ASSOC);
            if(!$variantRow){Response::error('La variante no pertenece a Pizza de la semana.',404);return;}
        } else {
            $variantRow=null;
        }

        // Modo creación/edición directa de receta desde el Laboratorio de Pizzas
        if(is_array($components)&&count($components)>0){
            $name=trim((string)$req->input('name',$variantRow['label']??'Pizza de la semana'));
            if($name===''){$name=$variantRow['label']??'Pizza de temporada';}
            $yield=max(0.0001,(float)$req->input('yield_quantity',1));
            $yieldUnit=trim((string)$req->input('yield_unit','u'))?:'u';
            $price=max(0,(float)$req->input('price',$variantRow['price']??0));
            $target=max(1,min(100,(float)$req->input('target_food_cost_pct',30)));

            $pdo->beginTransaction();
            try {
                if($recipeId<=0&&$variantId>0){
                    $existingLink=$pdo->prepare("SELECT recipe_id FROM seasonal_pizza_variant_recipes WHERE business_id=? AND variant_id=? LIMIT 1");
                    $existingLink->execute([$bid,$variantId]);
                    $recipeId=(int)($existingLink->fetchColumn()?:0);
                }
                if($recipeId>0){
                    $chk=$pdo->prepare("SELECT id FROM recipe_studio_recipes WHERE id=? AND business_id=? AND is_active=1 AND linked_product_id IS NULL LIMIT 1");
                    $chk->execute([$recipeId,$bid]);
                    if($chk->fetchColumn()){
                        $upd=$pdo->prepare("UPDATE recipe_studio_recipes SET name=?,yield_quantity=?,yield_unit=?,price=?,target_food_cost_pct=? WHERE id=? AND business_id=?");
                        $upd->execute([$name,$yield,$yieldUnit,$price,$target,$recipeId,$bid]);
                    } else {
                        $recipeId=0;
                    }
                }
                if($recipeId<=0){
                    $insR=$pdo->prepare("INSERT INTO recipe_studio_recipes (business_id,linked_product_id,name,recipe_type,yield_quantity,yield_unit,price,target_food_cost_pct,is_active) VALUES (?,NULL,?,'product',?,?,?,?,1)");
                    $insR->execute([$bid,$name,$yield,$yieldUnit,$price,$target]);
                    $recipeId=(int)$pdo->lastInsertId();
                }
                $pdo->prepare("DELETE FROM recipe_studio_components WHERE business_id=? AND recipe_id=?")->execute([$bid,$recipeId]);
                $insC=$pdo->prepare("INSERT INTO recipe_studio_components (business_id,recipe_id,component_type,supply_id,component_recipe_id,quantity,unit,sort_order) VALUES (?,?,?,?,?,?,?,?)");
                $order=0;
                foreach($components as $c){
                    if(!is_array($c)) continue;
                    // La cantidad 0 significa "ingrediente identificado, gramaje pendiente".
                    // Se conserva en la receta; Cost Engine ya trata cantidades <= 0 como incompletas
                    // y no genera un costo ficticio hasta que el usuario complete el dato.
                    $qty=max(0,(float)($c['quantity']??0));
                    $cid=(int)($c['component_id']??0);
                    if($cid<=0) continue;
                    $ct=($c['component_type']??'supply')==='recipe'?'recipe':'supply';
                    $unit=trim((string)($c['unit']??'kg'))?:'kg';
                    $insC->execute([$bid,$recipeId,$ct,$ct==='supply'?$cid:null,$ct==='recipe'?$cid:null,$qty,$unit,$order++]);
                }
                if($order===0){
                    throw new \RuntimeException('Agregá al menos un ingrediente con cantidad mayor a cero.');
                }
                if($variantId>0){
                    $save=$pdo->prepare("INSERT INTO seasonal_pizza_variant_recipes (business_id,variant_id,recipe_id)
                        VALUES (?,?,?) ON DUPLICATE KEY UPDATE recipe_id=VALUES(recipe_id)");
                    $save->execute([$bid,$variantId,$recipeId]);
                }
                $pdo->commit();
                Response::ok(['success'=>true,'variant_id'=>$variantId,'recipe_id'=>$recipeId]);
                return;
            } catch(\Throwable $e){
                if($pdo->inTransaction()) $pdo->rollBack();
                Response::error('No se pudo guardar la receta: '.$e->getMessage(),422);
                return;
            }
        }

        if($variantId<=0||$recipeId<=0){Response::error('Variante y receta son obligatorias.',422);return;}
        $r=$pdo->prepare("SELECT id,name,yield_quantity,yield_unit,price,target_food_cost_pct FROM recipe_studio_recipes
            WHERE id=? AND business_id=? AND is_active=1 AND recipe_type='product' LIMIT 1");
        $r->execute([$recipeId,$bid]);
        $recipeRow=$r->fetch(\PDO::FETCH_ASSOC);
        if(!$recipeRow){Response::error('La receta no existe o no está activa.',404);return;}

        // Si la receta ya está vinculada a otra variante, clonarla para evitar colisión en uq_seasonal_variant_recipe
        $usedByOther=$pdo->prepare("SELECT variant_id FROM seasonal_pizza_variant_recipes WHERE business_id=? AND recipe_id=? AND variant_id<>? LIMIT 1");
        $usedByOther->execute([$bid,$recipeId,$variantId]);
        if($usedByOther->fetchColumn()){
            $pdo->beginTransaction();
            try {
                $cloneName=($variantRow['label']??$recipeRow['name']).' ('.($recipeRow['name']).')';
                $insClone=$pdo->prepare("INSERT INTO recipe_studio_recipes (business_id,linked_product_id,name,recipe_type,yield_quantity,yield_unit,price,target_food_cost_pct,is_active) VALUES (?,NULL,?,'product',?,?,?,?,1)");
                $insClone->execute([$bid,mb_substr($cloneName,0,160),(float)$recipeRow['yield_quantity'],(string)$recipeRow['yield_unit'],(float)$recipeRow['price'],(float)$recipeRow['target_food_cost_pct']]);
                $newRecipeId=(int)$pdo->lastInsertId();
                $copyComp=$pdo->prepare("INSERT INTO recipe_studio_components (business_id,recipe_id,component_type,supply_id,component_recipe_id,quantity,unit,sort_order)
                    SELECT business_id,?,component_type,supply_id,component_recipe_id,quantity,unit,sort_order FROM recipe_studio_components WHERE business_id=? AND recipe_id=?");
                $copyComp->execute([$newRecipeId,$bid,$recipeId]);
                $recipeId=$newRecipeId;
                $pdo->commit();
            } catch(\Throwable $e){
                if($pdo->inTransaction()) $pdo->rollBack();
                Response::error('No se pudo vincular la receta: '.$e->getMessage(),422);
                return;
            }
        }

        $save=$pdo->prepare("INSERT INTO seasonal_pizza_variant_recipes (business_id,variant_id,recipe_id)
            VALUES (?,?,?) ON DUPLICATE KEY UPDATE recipe_id=VALUES(recipe_id)");
        $save->execute([$bid,$variantId,$recipeId]);
        Response::ok(['success'=>true,'variant_id'=>$variantId,'recipe_id'=>$recipeId]);
    }

    public function addAvailabilityPeriod(Request $req): void
    {
        $bid=(int)$req->auth['business_id'];
        $variantId=(int)$req->param('variant_id');
        $start=trim((string)$req->input('start_date',''));
        $end=trim((string)$req->input('end_date',''));
        $replace=(bool)$req->input('replace',true);
        if(!preg_match('/^\d{4}-\d{2}-\d{2}$/',$start)||!preg_match('/^\d{4}-\d{2}-\d{2}$/',$end)||$start>$end){
            Response::error('Indicá un período válido, con inicio y fin.',422);return;
        }
        $pdo=Database::pdo();
        self::ensureTables($pdo);
        $v=$pdo->prepare("SELECT pv.id FROM product_variants pv JOIN products p
            ON p.id=pv.product_id AND p.business_id=pv.business_id
            WHERE pv.id=? AND pv.business_id=? AND p.name='Pizza de la semana' LIMIT 1");
        $v->execute([$variantId,$bid]);
        if(!$v->fetchColumn()){Response::error('La variante no pertenece a Pizza de la semana.',404);return;}
        if($replace){
            $del=$pdo->prepare("DELETE FROM seasonal_pizza_variant_periods WHERE business_id=? AND variant_id=? AND source='manual' AND start_date<=? AND COALESCE(end_date,'9999-12-31')>=?");
            $del->execute([$bid,$variantId,$end,$start]);
        } else {
            $overlap=$pdo->prepare("SELECT COUNT(*) FROM seasonal_pizza_variant_periods
                WHERE business_id=? AND variant_id=? AND source='manual' AND start_date<=?
                  AND COALESCE(end_date,'9999-12-31')>=?");
            $overlap->execute([$bid,$variantId,$end,$start]);
            if((int)$overlap->fetchColumn()>0){Response::error('El período se superpone con otro período ya registrado.',409);return;}
        }
        $save=$pdo->prepare("INSERT INTO seasonal_pizza_variant_periods
            (business_id,variant_id,start_date,end_date,source,verified,notes)
            VALUES (?,?,?,?,'manual',1,'Período confirmado desde Laboratorio de pizzas.')");
        $save->execute([$bid,$variantId,$start,$end]);
        Response::ok(['success'=>true,'variant_id'=>$variantId,'start_date'=>$start,'end_date'=>$end]);
    }

    public function unlinkRecipe(Request $req): void
    {
        $bid=(int)$req->auth['business_id'];$variantId=(int)$req->param('variant_id');
        $pdo=Database::pdo();
        self::ensureTables($pdo);
        $pdo->prepare("DELETE FROM seasonal_pizza_variant_recipes WHERE business_id=? AND variant_id=?")
            ->execute([$bid,$variantId]);
        Response::ok(['success'=>true]);
    }

    private static function normalizeKey(string $val): string
    {
        $v = mb_strtolower(trim($val), 'UTF-8');
        $v = preg_replace('/\s*\[ingrediente\s*\d+\]\s*$/iu', '', $v) ?? $v;
        $v = strtr($v, [
            'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u',
            'ä' => 'a', 'ë' => 'e', 'ï' => 'i', 'ö' => 'o', 'ü' => 'u',
            'à' => 'a', 'è' => 'e', 'ì' => 'i', 'ò' => 'o', 'ù' => 'u',
            'ñ' => 'n', 'ç' => 'c',
        ]);
        $v = preg_replace('/[^a-z0-9]+/u', ' ', $v) ?? $v;
        return trim($v);
    }

    public function revertImport(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $mode = trim((string) $req->input('mode', 'date'));
        $date = trim((string) $req->input('date', '2026-11-17'));
        $dryRun = (bool) $req->input('dry_run', false);
        $pizzaNames = (array) ($req->input('pizza_names') ?? []);
        $ingredientNames = (array) ($req->input('ingredient_names') ?? []);

        $pdo = Database::pdo();
        self::ensureTables($pdo);

        $recipeRows = [];
        if ($mode === 'csv' && count($pizzaNames) > 0) {
            $targetPizzaKeys = [];
            foreach ($pizzaNames as $pn) {
                $k = self::normalizeKey((string) $pn);
                if ($k !== '') {
                    $targetPizzaKeys[$k] = true;
                    $noPrefix = preg_replace('/^pizza\s+/u', '', $k) ?? $k;
                    if ($noPrefix !== '') {
                        $targetPizzaKeys[$noPrefix] = true;
                    }
                }
            }

            $stmt = $pdo->prepare("
                SELECT id, name, price, created_at
                  FROM recipe_studio_recipes
                 WHERE business_id = ? AND linked_product_id IS NULL AND recipe_type = 'product'
                 ORDER BY id ASC
            ");
            $stmt->execute([$bid]);
            foreach ($stmt->fetchAll(\PDO::FETCH_ASSOC) as $row) {
                $fullKey = self::normalizeKey((string) $row['name']);
                $baseName = explode('·', (string) $row['name'])[0] ?? (string) $row['name'];
                $baseKey = self::normalizeKey($baseName);
                $noPrefixKey = preg_replace('/^pizza\s+/u', '', $baseKey) ?? $baseKey;
                if (isset($targetPizzaKeys[$fullKey]) || isset($targetPizzaKeys[$baseKey]) || isset($targetPizzaKeys[$noPrefixKey])) {
                    $recipeRows[] = $row;
                }
            }
        } else {
            if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
                Response::error('Indicá una fecha válida (YYYY-MM-DD).', 422);
                return;
            }
            // Cubrir tanto la fecha en UTC como la madrugada hora Argentina (UTC-3 -> hasta +08:00 UTC del día siguiente)
            $startTs = $date . ' 00:00:00';
            $endTs = date('Y-m-d', strtotime($date . ' +1 day')) . ' 08:00:00';
            $stmt = $pdo->prepare("
                SELECT id, name, price, created_at
                  FROM recipe_studio_recipes
                 WHERE business_id = ?
                   AND linked_product_id IS NULL
                   AND recipe_type = 'product'
                   AND created_at >= ?
                   AND created_at <= ?
                 ORDER BY id ASC
            ");
            $stmt->execute([$bid, $startTs, $endTs]);
            $recipeRows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        }

        $recipeIds = array_map(static fn(array $r): int => (int) $r['id'], $recipeRows);

        // Contar vínculos en seasonal_pizza_variant_recipes y componentes en recipe_studio_components
        $linksCount = 0;
        $componentsCount = 0;
        if (count($recipeIds) > 0) {
            $placeholders = implode(',', array_fill(0, count($recipeIds), '?'));
            $linkStmt = $pdo->prepare("SELECT COUNT(*) FROM seasonal_pizza_variant_recipes WHERE business_id = ? AND recipe_id IN ($placeholders)");
            $linkStmt->execute(array_merge([$bid], $recipeIds));
            $linksCount = (int) $linkStmt->fetchColumn();

            $compStmt = $pdo->prepare("SELECT COUNT(*) FROM recipe_studio_components WHERE business_id = ? AND recipe_id IN ($placeholders)");
            $compStmt->execute(array_merge([$bid], $recipeIds));
            $componentsCount = (int) $compStmt->fetchColumn();
        }

        // Identificar insumos auto-creados por el importador CSV (category = 'Otros', cost IS NULL, stock = 0)
        // que no estén usados por ninguna otra receta fuera del lote a eliminar ni tengan movimientos de stock
        $excludeRecipeSql = '';
        $supplyParams = [$bid];
        if (count($recipeIds) > 0) {
            $placeholders = implode(',', array_fill(0, count($recipeIds), '?'));
            $excludeRecipeSql = " AND rsc.recipe_id NOT IN ($placeholders)";
            $supplyParams = array_merge([$bid], $recipeIds);
        }

        if ($mode === 'csv' && count($ingredientNames) > 0) {
            $targetIngKeys = [];
            foreach ($ingredientNames as $in) {
                $k = self::normalizeKey((string) $in);
                if ($k !== '') {
                    $targetIngKeys[$k] = true;
                }
            }
            $supStmt = $pdo->prepare("
                SELECT s.id, s.name, s.unit, s.created_at
                  FROM supplies s
                 WHERE s.business_id = ?
                   AND s.cost IS NULL
                   AND COALESCE(s.stock, 0) = 0
                   AND NOT EXISTS (
                       SELECT 1 FROM recipe_studio_components rsc
                        WHERE rsc.business_id = s.business_id
                          AND rsc.supply_id = s.id
                          $excludeRecipeSql
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM supply_movements sm
                        WHERE sm.business_id = s.business_id
                          AND sm.supply_id = s.id
                   )
                 ORDER BY s.id ASC
            ");
            $supStmt->execute($supplyParams);
            $supplyRows = [];
            foreach ($supStmt->fetchAll(\PDO::FETCH_ASSOC) as $sRow) {
                if (isset($targetIngKeys[self::normalizeKey((string) $sRow['name'])])) {
                    $supplyRows[] = $sRow;
                }
            }
        } else {
            $startTs = $date . ' 00:00:00';
            $endTs = date('Y-m-d', strtotime($date . ' +1 day')) . ' 08:00:00';
            $supStmt = $pdo->prepare("
                SELECT s.id, s.name, s.unit, s.created_at
                  FROM supplies s
                 WHERE s.business_id = ?
                   AND s.cost IS NULL
                   AND COALESCE(s.stock, 0) = 0
                   AND s.created_at >= ?
                   AND s.created_at <= ?
                   AND NOT EXISTS (
                       SELECT 1 FROM recipe_studio_components rsc
                        WHERE rsc.business_id = s.business_id
                          AND rsc.supply_id = s.id
                          $excludeRecipeSql
                   )
                   AND NOT EXISTS (
                       SELECT 1 FROM supply_movements sm
                        WHERE sm.business_id = s.business_id
                          AND sm.supply_id = s.id
                   )
                 ORDER BY s.id ASC
            ");
            $supStmt->execute(array_merge([$bid, $startTs, $endTs], count($recipeIds) > 0 ? $recipeIds : []));
            $supplyRows = $supStmt->fetchAll(\PDO::FETCH_ASSOC);
        }

        $supplyIds = array_map(static fn(array $s): int => (int) $s['id'], $supplyRows);

        if ($dryRun) {
            Response::ok([
                'dry_run' => true,
                'mode' => $mode,
                'date' => $date,
                'recipes_count' => count($recipeIds),
                'links_count' => $linksCount,
                'components_count' => $componentsCount,
                'supplies_count' => count($supplyIds),
                'recipes_sample' => array_slice(array_map(static fn(array $r): string => (string) $r['name'], $recipeRows), 0, 25),
                'supplies_sample' => array_slice(array_map(static fn(array $s): string => (string) $s['name'], $supplyRows), 0, 25),
            ]);
            return;
        }

        $pdo->beginTransaction();
        try {
            if (count($recipeIds) > 0) {
                $placeholders = implode(',', array_fill(0, count($recipeIds), '?'));
                $params = array_merge([$bid], $recipeIds);
                $pdo->prepare("DELETE FROM seasonal_pizza_variant_recipes WHERE business_id = ? AND recipe_id IN ($placeholders)")->execute($params);
                $pdo->prepare("DELETE FROM recipe_studio_components WHERE business_id = ? AND recipe_id IN ($placeholders)")->execute($params);
                $pdo->prepare("DELETE FROM recipe_studio_recipes WHERE business_id = ? AND linked_product_id IS NULL AND id IN ($placeholders)")->execute($params);
            }
            if (count($supplyIds) > 0) {
                $sPlaceholders = implode(',', array_fill(0, count($supplyIds), '?'));
                $sParams = array_merge([$bid], $supplyIds);
                $pdo->prepare("DELETE FROM supplies WHERE business_id = ? AND id IN ($sPlaceholders)")->execute($sParams);
            }
            $pdo->commit();

            Response::ok([
                'dry_run' => false,
                'mode' => $mode,
                'date' => $date,
                'deleted_recipes' => count($recipeIds),
                'deleted_links' => $linksCount,
                'deleted_components' => $componentsCount,
                'deleted_supplies' => count($supplyIds),
            ]);
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            Response::error('No se pudo revertir la importación: ' . $e->getMessage(), 422);
        }
    }
}
