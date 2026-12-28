<?php
namespace Pizzalog\Controllers;

use Pizzalog\Core\Request;
use Pizzalog\Core\Response;
use Pizzalog\Repositories\CustomerRepository;
use Pizzalog\Services\CustomerReconcilerService;

/**
 * Clientes (CRM para delivery y pedidos recurrentes).
 * Lectura y alta: cualquier usuario autenticado (el cajero los carga al tomar un pedido).
 * Edición, borrado, conciliación con DeepSeek y analítica: admin/manager.
 */
class CustomerController
{
    private CustomerRepository $repo;
    private CustomerReconcilerService $reconciler;

    public function __construct()
    {
        $this->repo       = new CustomerRepository();
        $this->reconciler = new CustomerReconcilerService();
    }

    /** GET /customers?q=&sort=name_asc|name_desc|date_desc|date_asc */
    public function index(Request $req): void
    {
        $q    = $req->query['q'] ?? null;
        $sort = (string) ($req->query['sort'] ?? 'name_asc');
        Response::ok(['customers' => $this->repo->list((int) $req->auth['business_id'], $q, 500, $sort)]);
    }

    /** GET /customers/unified?q=&sort=name_asc|name_desc|date_desc|date_asc */
    public function unified(Request $req): void
    {
        $bid  = (int) $req->auth['business_id'];
        $q    = $req->query['q'] ?? null;
        $sort = (string) ($req->query['sort'] ?? 'name_asc');
        Response::ok($this->reconciler->buildUnifiedView($bid, $q, $sort));
    }

    /** GET /customers/insights?min_orders=&segment=&q=&sort= */
    public function insights(Request $req): void
    {
        $bid       = (int) $req->auth['business_id'];
        $minOrders = max(1, (int) ($req->query['min_orders'] ?? 1));
        $segment   = isset($req->query['segment']) ? (string) $req->query['segment'] : null;
        $q         = isset($req->query['q']) ? (string) $req->query['q'] : null;
        $sort      = (string) ($req->query['sort'] ?? 'orders_desc');
        Response::ok($this->reconciler->buildInsights($bid, $minOrders, $segment, $q, $sort));
    }

    /** POST /customers/reconcile/preview   Body: { deepseek_api_key? } */
    public function reconcilePreview(Request $req): void
    {
        $bid    = (int) $req->auth['business_id'];
        $apiKey = trim((string) $req->input('deepseek_api_key', '')) ?: null;
        Response::ok($this->reconciler->previewReconcile($bid, $apiKey));
    }

    /** POST /customers/reconcile/apply   Body: { actions: [...] } */
    public function reconcileApply(Request $req): void
    {
        $bid     = (int) $req->auth['business_id'];
        $actions = $req->input('actions', []);
        if (!is_array($actions) || $actions === []) {
            Response::error('No hay acciones seleccionadas para aplicar', 422);
        }
        Response::ok($this->reconciler->applyReconcile($bid, $actions));
    }

    /** GET /customers/{id} */
    public function show(Request $req): void
    {
        $customer = $this->repo->get((int) $req->auth['business_id'], (int) $req->param('id'));
        if (!$customer) {
            Response::error('Cliente no encontrado', 404);
        }
        Response::ok(['customer' => $customer]);
    }

    /** POST /customers */
    public function store(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $d   = $this->validate($req);
        $id  = $this->repo->create($bid, $d);
        Response::ok(['customer' => $this->repo->get($bid, $id)], 201);
    }

    /** PUT /customers/{id} */
    public function update(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        if (!$this->repo->get($bid, $id)) {
            Response::error('Cliente no encontrado', 404);
        }
        $this->repo->update($bid, $id, $this->validate($req));
        Response::ok(['customer' => $this->repo->get($bid, $id)]);
    }

    /** DELETE /customers/{id} */
    public function destroy(Request $req): void
    {
        $bid = (int) $req->auth['business_id'];
        $id  = (int) $req->param('id');
        if (!$this->repo->get($bid, $id)) {
            Response::error('Cliente no encontrado', 404);
        }
        $this->repo->delete($bid, $id);
        Response::ok(['deleted' => true]);
    }

    private function validate(Request $req): array
    {
        $name = trim((string) $req->input('name', ''));
        if ($name === '') {
            Response::error('El nombre es obligatorio', 422);
        }
        $data = [
            'name'    => $name,
            'phone'   => trim((string) $req->input('phone', '')) ?: null,
            'email'   => trim((string) $req->input('email', '')) ?: null,
            'address' => trim((string) $req->input('address', '')) ?: null,
            'notes'   => trim((string) $req->input('notes', '')) ?: null,
        ];
        if (array_key_exists('addresses', $req->body) && is_array($req->input('addresses'))) {
            $data['addresses'] = $req->input('addresses');
        }
        return $data;
    }
}
