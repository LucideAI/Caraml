type color = Red | Green | Blue
type 'a tree = Leaf | Node of 'a tree * 'a * 'a tree
type ('a, 'b) either = Left of 'a | Right of 'b
type point = { x : float; y : float }
type 'a counter = { mutable count : int; label : 'a }
exception Invalid of string * int
let favorite = Green
let colors = [Red; Blue]
let rec insert x = function
  | Leaf -> Node (Leaf, x, Leaf)
  | Node (l, v, r) -> if x < v then Node (insert x l, v, r) else Node (l, v, insert x r)
let rec to_list = function Leaf -> [] | Node (l, v, r) -> to_list l @ (v :: to_list r)
let rec depth = function Leaf -> 0 | Node (l, _, r) -> 1 + max (depth l) (depth r)
let numbers = insert 2 (insert 1 Leaf)
let words = insert "b" Leaf
let leaf = Leaf
let either f g = function Left a -> f a | Right b -> g b
let lefts l = List.filter_map (function Left a -> Some a | Right _ -> None) l
let origin = { x = 0.; y = 0. }
let norm p = sqrt (p.x *. p.x +. p.y *. p.y)
let translate p dx = { p with x = p.x +. dx }
let make_counter label = { count = 0; label }
let bump c = c.count <- c.count + 1; c
let label_of { label; _ } = label
let fail_at line = raise (Invalid ("bad", line))
let safe f x = try Ok (f x) with Invalid (msg, _) -> Error msg
let option_map f = function Some x -> Some (f x) | None -> None
let default d = function Some x -> x | None -> d
